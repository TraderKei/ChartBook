import { date, instant } from '../contract.js';
import { parseCsv, MAX_BYTES } from '../csv.js';

export const ecbUsdDataset = {
  id: 'ecb-usd-per-eur', revision: 1, name: 'ECB USD per EUR reference rate',
  assetClass: 'fx', market: 'ECB', providerCode: 'D.USD.EUR.SP00.A',
  kind: 'scalar', frequency: 'daily', method: 'api', sourceId: 'ECB',
  unit: 'USD per EUR', currency: 'USD', timeZone: 'Europe/Berlin',
  calendar: 'ECB reference rate publication days', sessionBoundary: '00:00',
  transformVersion: 'ecb-exr-csv-v1', adjustment: 'raw', precision: 8,
  allowNegative: false, allowZero: false, rights: 'verified', active: true,
  sourceUrl: 'https://data.ecb.europa.eu/data/datasets/EXR/EXR.D.USD.EUR.SP00.A',
  attribution: 'Source: European Central Bank (ECB)',
  rightsUrl: 'https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html',
  tags: ['FX', 'ECB', 'EUR', 'USD'],
};

export function ecbUrl(dataset, from, to) {
  instant(from);
  instant(to);
  if (Date.parse(from) >= Date.parse(to)) throw new Error('Invalid collection range');
  if (dataset.sourceId !== 'ECB' || dataset.providerCode !== 'D.USD.EUR.SP00.A' ||
      dataset.kind !== 'scalar' || dataset.unit !== 'USD per EUR' || dataset.frequency !== 'daily' ||
      dataset.adjustment !== 'raw' || dataset.method !== 'api') throw new Error('Unsupported ECB dataset definition');
  const url = new URL('https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A');
  url.searchParams.set('startPeriod', from.slice(0, 10));
  url.searchParams.set('endPeriod', new Date(Date.parse(to) - 1).toISOString().slice(0, 10));
  url.searchParams.set('format', 'csvdata');
  return url.href;
}

export function decodeEcb(bytes, from, to) {
  return parseCsv(bytes).map((row, index) => {
    if (row.KEY !== 'EXR.D.USD.EUR.SP00.A' || row.FREQ !== 'D' || row.CURRENCY !== 'USD' ||
        row.CURRENCY_DENOM !== 'EUR' || row.EXR_TYPE !== 'SP00' || row.EXR_SUFFIX !== 'A') {
      throw new Error(`ECB record ${index + 2}: unexpected series`);
    }
    date(row.TIME_PERIOD);
    if (row.UNIT_MULT && row.UNIT_MULT !== '0') throw new Error('Unsupported ECB unit multiplier');
    if (row.OBS_STATUS && !['A', 'P', 'E', 'M'].includes(row.OBS_STATUS)) throw new Error(`Unsupported ECB observation status ${row.OBS_STATUS}`);
    const missing = row.OBS_VALUE === '' || row.OBS_STATUS === 'M';
    if (row.OBS_STATUS === 'M' && row.OBS_VALUE !== '') throw new Error('ECB missing observation has a value');
    return {
      period: row.TIME_PERIOD,
      // Date label only. This UTC anchor does not assert an intraday quote/publication time.
      observedAt: `${row.TIME_PERIOD}T00:00:00.000Z`, publishedAt: null,
      status: missing ? 'missing' : 'observed',
      values: missing ? null : { value: row.OBS_VALUE },
    };
  }).filter(row => Date.parse(row.observedAt) >= Date.parse(from) && Date.parse(row.observedAt) < Date.parse(to));
}

export async function fetchEcb(url, fetcher = fetch) {
  const response = await fetcher(url, { headers: { Accept: 'text/csv' }, redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`ECB HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('ECB response exceeds 8 MiB');
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** @type {import('../contract.js').DataAdapter} */
export const ecbAdapter = { id: 'ecb', sourceUrl: ecbUrl, fetchRaw: fetchEcb, decode: decodeEcb };
