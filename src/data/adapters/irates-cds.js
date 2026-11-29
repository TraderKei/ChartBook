import { date, instant } from '../contract.js';
import { parseCsv, MAX_BYTES } from '../csv.js';

const names = {
  oracle: { id: 'irates-oracle-cds-5y', name: 'Oracle 5Y CDS · public trades', code: 'oracle' },
  coreweave: { id: 'irates-coreweave-cds-5y', name: 'CoreWeave 5Y CDS · public trades', code: 'coreweave' },
};

export const cdsDatasets = Object.values(names).map(({ id, name, code }) => ({
  id, revision: 1, name, assetClass: 'rate', market: 'US CDS', providerCode: code,
  kind: 'scalar', frequency: 'daily', method: 'api', sourceId: 'IRATES_DTCC',
  unit: 'bp', currency: 'USD', timeZone: 'America/New_York',
  calendar: 'SEC swap tape dates', sessionBoundary: '00:00',
  transformVersion: 'irates-cds-5y-csv-v1', adjustment: 'raw', precision: 1,
  allowNegative: false, allowZero: false, rights: 'verified', active: true,
  sourceUrl: `https://irates.today/name/${code}.html`,
  attribution: 'Open-Sourced Rates Observatory, irates.today; derived from DTCC SEC public dissemination',
  rightsUrl: 'https://irates.today/about.html',
  tags: ['CDS', '5Y', 'DTCC', code],
}));

export function cdsUrl(dataset, from, to) {
  instant(from); instant(to);
  if (Date.parse(from) >= Date.parse(to)) throw new Error('Invalid collection range');
  if (dataset.sourceId !== 'IRATES_DTCC' || dataset.method !== 'api' ||
      dataset.kind !== 'scalar' || dataset.frequency !== 'daily' || dataset.unit !== 'bp' ||
      dataset.adjustment !== 'raw' || !names[dataset.providerCode] ||
      dataset.id !== names[dataset.providerCode].id) throw new Error('Unsupported CDS dataset definition');
  return `https://irates.today/name/${dataset.providerCode}.csv`;
}

export function decodeCds(bytes, from, to) {
  const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const stripped = csv.replace(/(?:\r?\n)# Source: SEC security-based swap data via DTCC public dissemination; calculations irates\.today\. https:\/\/irates\.today\/name\/(?:oracle|coreweave)\.html\r?\n?$/, '\n');
  if (stripped === csv) throw new Error('CDS attribution footer missing');
  const rows = parseCsv(new TextEncoder().encode(stripped));
  if (!rows.length || !rows.every(row => Object.keys(row).join(',') === 'date,cds_5y_bp,cds_prints,cds_notional_musd,share_price_swap_tape')) {
    throw new Error('Unexpected CDS CSV schema');
  }
  const seen = new Set();
  return rows.map((row, index) => {
    date(row.date);
    if (seen.has(row.date)) throw new Error(`CDS record ${index + 2}: duplicate date`);
    seen.add(row.date);
    if (row.cds_5y_bp && !/^(?:0|[1-9]\d*)(?:\.\d)?$/.test(row.cds_5y_bp)) throw new Error(`CDS record ${index + 2}: invalid spread`);
    if (!/^(?:0|[1-9]\d*)$/.test(row.cds_prints)) throw new Error(`CDS record ${index + 2}: invalid print count`);
    return { period: row.date, observedAt: `${row.date}T00:00:00.000Z`, publishedAt: null,
      status: row.cds_5y_bp ? 'observed' : 'missing', values: row.cds_5y_bp ? { value: row.cds_5y_bp } : null };
  }).filter(row => Date.parse(row.observedAt) >= Date.parse(from) && Date.parse(row.observedAt) < Date.parse(to));
}

export async function fetchCds(url, fetcher = fetch) {
  const response = await fetcher(url, { headers: { Accept: 'text/csv' }, redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`CDS HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('CDS response exceeds 8 MiB');
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export const cdsAdapter = { id: 'irates-cds', sourceUrl: cdsUrl, fetchRaw: fetchCds, decode: decodeCds };
