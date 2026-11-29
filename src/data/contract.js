/** C1 serializable data contracts. Values remain decimal strings throughout. */
function requireValue(condition, message) {
  if (!condition) throw new TypeError(message);
}

function text(value, field) {
  requireValue(typeof value === 'string' && value.trim().length > 0, `${field} is required`);
}

function choice(value, choices, field) {
  requireValue(choices.includes(value), `Invalid ${field}`);
}

export function date(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'Invalid date');
  const parsed = new Date(`${value}T00:00:00Z`);
  requireValue(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, 'Invalid calendar date');
}

export function instant(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value), 'UTC instant required');
  date(value.slice(0, 10));
  requireValue(Number(value.slice(11, 13)) < 24 && Number(value.slice(14, 16)) < 60 && Number(value.slice(17, 19)) < 60, 'Invalid clock time');
  return Date.parse(value);
}

function decimal(value, precision, allowNegative, allowZero) {
  requireValue(typeof value === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value), 'Decimal string required');
  requireValue((value.split('.')[1]?.length ?? 0) <= precision, 'Decimal precision exceeded');
  const zero = /^-?0(\.0+)?$/.test(value);
  requireValue(allowZero || !zero, 'Zero is not allowed');
  requireValue(allowNegative || !value.startsWith('-') || zero, 'Negative value is not allowed');
  return BigInt(value.replace('.', '')) * 10n ** BigInt(precision - (value.split('.')[1]?.length ?? 0));
}

export function validateDataset(dataset) {
  requireValue(dataset && typeof dataset === 'object', 'Dataset required');
  for (const field of ['id', 'name', 'market', 'providerCode', 'unit', 'calendar', 'sessionBoundary', 'sourceId', 'transformVersion']) text(dataset[field], field);
  choice(dataset.assetClass, ['equity', 'index', 'future', 'fx', 'rate', 'bond', 'economic', 'commodity', 'crypto', 'other'], 'asset class');
  choice(dataset.kind, ['ohlcv', 'close', 'settlement', 'scalar', 'release'], 'observation kind');
  choice(dataset.frequency, ['daily', 'weekly', 'monthly', 'quarterly', 'annual', 'irregular', 'intraday'], 'frequency');
  choice(dataset.method, ['api', 'csv', 'manual'], 'collection method');
  choice(dataset.adjustment, ['raw', 'split', 'total-return', 'continuous', 'not-applicable'], 'adjustment');
  choice(dataset.rights, ['unverified', 'verified', 'user-owned'], 'rights');
  requireValue(Number.isSafeInteger(dataset.revision) && dataset.revision > 0, 'Positive revision required');
  requireValue(Number.isInteger(dataset.precision) && dataset.precision >= 0 && dataset.precision <= 30, 'Invalid precision');
  requireValue(typeof dataset.allowNegative === 'boolean' && typeof dataset.allowZero === 'boolean', 'Value policy required');
  text(dataset.timeZone, 'timeZone');
  requireValue(/^([01]\d|2[0-3]):[0-5]\d$/.test(dataset.sessionBoundary), 'Invalid session boundary');
  if (dataset.active !== undefined) requireValue(typeof dataset.active === 'boolean', 'Invalid active flag');
  if (dataset.tags !== undefined) requireValue(Array.isArray(dataset.tags) && dataset.tags.every(tag => typeof tag === 'string'), 'Invalid tags');
  new Intl.DateTimeFormat('en', { timeZone: dataset.timeZone });
  if (dataset.assetClass === 'future') {
    if (dataset.adjustment === 'continuous') {
      text(dataset.rollRule, 'rollRule');
      text(dataset.connectionRule, 'connectionRule');
    } else {
      requireValue(/^\d{4}-(0[1-9]|1[0-2])$/.test(dataset.contractMonth), 'Contract month required');
    }
  }
  if (dataset.kind === 'release') choice(dataset.seasonalAdjustment, ['adjusted', 'unadjusted', 'not-applicable'], 'seasonal adjustment');
  return structuredClone(dataset);
}

export function validateObservation(dataset, observation) {
  validateDataset(dataset);
  requireValue(observation && typeof observation === 'object', 'Observation required');
  for (const field of ['id', 'sourceId', 'rawReference']) text(observation[field], field);
  requireValue(observation.datasetId === dataset.id && observation.datasetRevision === dataset.revision, 'Dataset version mismatch');
  requireValue(observation.sourceId === dataset.sourceId, 'Source mismatch');
  date(observation.period);
  const received = instant(observation.receivedAt);
  const observed = instant(observation.observedAt);
  requireValue(observed <= received, 'Observation is later than receipt');
  if (observation.publishedAt !== null) requireValue(instant(observation.publishedAt) <= received, 'Publication is later than receipt');
  requireValue(Number.isSafeInteger(observation.revision) && observation.revision > 0, 'Observation revision required');
  choice(observation.status, ['observed', 'missing', 'closed', 'unreleased', 'failed'], 'observation status');
  if (observation.status !== 'observed') {
    requireValue(observation.values === null, 'Unavailable observations must have null values');
    return structuredClone(observation);
  }
  const fields = dataset.kind === 'ohlcv' ? ['open', 'high', 'low', 'close', 'volume'] : ['value'];
  const values = observation.values;
  requireValue(values && Object.keys(values).length === fields.length, 'Unexpected value fields');
  for (const field of fields) {
    if (field === 'volume' && values[field] === null) continue;
    decimal(values[field], dataset.precision, field === 'volume' ? false : dataset.allowNegative, field === 'volume' ? true : dataset.allowZero);
  }
  if (dataset.kind === 'ohlcv') {
    const numbers = Object.fromEntries(['open', 'high', 'low', 'close'].map(field => [field, decimal(values[field], dataset.precision, true, true)]));
    requireValue(numbers.low <= numbers.open && numbers.low <= numbers.close && numbers.high >= numbers.open && numbers.high >= numbers.close && numbers.low <= numbers.high, 'Invalid OHLC range');
  }
  return structuredClone(observation);
}

/** Append-only pure operation. Identical retries are idempotent; conflicting IDs fail. */
export function appendObservation(history, dataset, input) {
  const observation = validateObservation(dataset, input);
  const prior = history.find(item => item.id === observation.id);
  if (prior) {
    requireValue(canonical(prior) === canonical(observation), 'Observation ID conflict');
    return structuredClone(history);
  }
  const revisions = history.filter(item => item.datasetId === observation.datasetId && item.period === observation.period && item.observedAt === observation.observedAt);
  const expected = Math.max(0, ...revisions.map(item => item.revision)) + 1;
  requireValue(observation.revision === expected, 'Revision must follow existing history');
  return [...structuredClone(history), observation];
}

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

/** Public information cutoff. Unknown publication times fall back to receipt time. */
export function seriesAsOf(history, datasetId, cutoff) {
  const at = instant(cutoff);
  const selected = new Map();
  for (const item of history) {
    if (item.datasetId !== datasetId || instant(item.publishedAt ?? item.receivedAt) > at || instant(item.observedAt) > at) continue;
    const key = `${item.period}/${item.observedAt}`;
    if (!selected.has(key) || selected.get(key).revision < item.revision) selected.set(key, item);
  }
  return structuredClone([...selected.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt)));
}

/**
 * @typedef {Object} CollectionRequest
 * @property {object} dataset Validated dataset definition
 * @property {string} requestId Stable retry identifier
 * @property {string} from Inclusive UTC instant
 * @property {string} to Exclusive UTC instant
 * @property {AbortSignal} [signal]
 *
 * @typedef {Object} DataAdapter
 * @property {string} id Stable adapter name used in collection receipts
 * @property {(dataset: object, from: string, to: string) => string} sourceUrl Validate the dataset and build its source URL
 * @property {(url: string, fetcher?: typeof fetch) => Promise<Uint8Array>} fetchRaw Fetch bounded original bytes
 * @property {(bytes: Uint8Array, from: string, to: string) => object[]} decode Decode candidate observations; throw on invalid source
 *
 * The collection service preserves original bytes on decoding failures. The repository
 * assigns IDs, revisions, receipt times and raw references in a single transaction.
 */
