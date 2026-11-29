import { date } from './contract.js';

export const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_ROWS = 50000;

/** Strict UTF-8 CSV, including BOM, CRLF, quoted commas and embedded newlines. */
export function parseCsv(bytes) {
  if (bytes.byteLength > MAX_BYTES) throw new Error('CSV exceeds 8 MiB');
  const input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
      continue;
    }
    if (char === '"') {
      if (field !== '' || closed) throw new Error('Unexpected CSV quote');
      quoted = true;
    } else if (char === ',' || char === '\n' || char === '\r') {
      row.push(field);
      field = '';
      closed = false;
      if (char !== ',') {
        if (char === '\r' && input[i + 1] === '\n') i++;
        rows.push(row);
        row = [];
        if (rows.length > MAX_ROWS + 1) throw new Error('CSV row limit exceeded');
      }
    } else {
      if (closed) throw new Error('Characters after closing CSV quote');
      field += char;
    }
  }
  if (quoted) throw new Error('Unclosed CSV quote');
  if (row.length || field !== '' || closed) rows.push([...row, field]);
  if (rows.length > MAX_ROWS + 1) throw new Error('CSV row limit exceeded');
  const headers = rows.shift();
  if (!headers?.length || headers.some(header => !header) || new Set(headers).size !== headers.length) throw new Error('Missing or duplicate CSV headers');
  return rows.map((cells, index) => {
    if (cells.length !== headers.length) throw new Error(`CSV record ${index + 2}: column count mismatch`);
    return Object.fromEntries(headers.map((header, column) => [header, cells[column]]));
  });
}

export function csvObservations(bytes, dataset) {
  return parseCsv(bytes).map((row, index) => {
    try {
      date(row.period);
      const status = row.status || 'observed';
      const expectedRevision = row.expectedRevision ? Number(row.expectedRevision) : 0;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('Invalid expectedRevision');
      const values = dataset.kind === 'ohlcv'
        ? { open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume || null }
        : { value: row.value };
      if (status !== 'observed' && Object.values(values).some(value => value != null && value !== '')) throw new Error('Unavailable row contains a value');
      return {
        period: row.period,
        observedAt: row.observedAt,
        publishedAt: row.publishedAt || null,
        status,
        values: status === 'observed' ? values : null,
        expectedRevision,
      };
    } catch (error) {
      throw new Error(`CSV record ${index + 2}: ${error.message}`);
    }
  });
}
