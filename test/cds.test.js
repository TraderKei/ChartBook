import test from 'node:test';
import assert from 'node:assert/strict';
import { cdsDatasets, cdsUrl, decodeCds } from '../src/data/adapters/irates-cds.js';

const from = '2026-11-23T00:00:00Z';
const to = '2026-11-26T00:00:00Z';

test('public CDS CSV keeps no-print days missing and never carries forward a spread', () => {
  const source = `date,cds_5y_bp,cds_prints,cds_notional_musd,share_price_swap_tape\n2026-11-23,317.0,4,20.0,113.6567\n2026-11-24,365.0,16,69.0,109.5777\n2026-11-25,,9,40.0,\n# Source: SEC security-based swap data via DTCC public dissemination; calculations irates.today. https://irates.today/name/oracle.html\n`;
  const rows = decodeCds(new TextEncoder().encode(source), from, to);
  assert.deepEqual(rows.map(row => [row.period, row.status, row.values?.value]), [
    ['2026-11-23', 'observed', '317.0'],
    ['2026-11-24', 'observed', '365.0'],
    ['2026-11-25', 'missing', undefined],
  ]);
  assert.equal(cdsUrl(cdsDatasets[0], from, to), 'https://irates.today/name/oracle.csv');
});
