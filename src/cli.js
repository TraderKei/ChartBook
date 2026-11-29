import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ChartbookStore } from './data/store.js';
import { importCsv, importManual, collectEcb, collectCds } from './data/imports.js';
import { ecbUsdDataset } from './data/adapters/ecb.js';
import { cdsDatasets } from './data/adapters/irates-cds.js';

const help = `Chartbook C2
  npm run chartbook -- datasets [search]
  npm run chartbook -- dataset-save definition.json expectedRevision requestId
  npm run chartbook -- dataset-history datasetId
  npm run chartbook -- seed-ecb requestId
  npm run chartbook -- csv datasetId datasetRevision input.csv requestId
  npm run chartbook -- manual datasetId datasetRevision rows.json requestId
  npm run chartbook -- ecb datasetId datasetRevision fromUTC toUTC requestId
  npm run chartbook -- seed-cds oracle|coreweave requestId
  npm run chartbook -- cds datasetId datasetRevision fromUTC toUTC requestId
  npm run chartbook -- series datasetId [cutoffUTC]
  npm run chartbook -- history datasetId
  npm run chartbook -- receipts [datasetId]
  npm run chartbook -- receipt requestId

CHARTBOOK_DB sets the SQLite path. Default: .chartbook/chartbook.sqlite
Dataset edits/deactivation use dataset-save with revision = expectedRevision + 1.
Failed/pending request IDs retain their receipt. Use a new request ID to explicitly retry.
`;

const [command, ...args] = process.argv.slice(2);
if (!command || command === 'help') {
  console.log(help);
} else {
  let store;
  try {
    const arities = { datasets: [0, 1], 'dataset-save': [3, 3], 'dataset-history': [1, 1],
      'seed-ecb': [1, 1], 'seed-cds': [2, 2], csv: [4, 4], manual: [4, 4], ecb: [5, 5], cds: [5, 5],
      series: [1, 2], history: [1, 1], receipts: [0, 1], receipt: [1, 1] };
    const arity = arities[command];
    if (!arity || args.length < arity[0] || args.length > arity[1]) throw new Error(help);
    store = new ChartbookStore(resolve(process.env.CHARTBOOK_DB || '.chartbook/chartbook.sqlite'));
    let result;
    switch (command) {
      case 'datasets': result = store.datasets({ query: args[0] }); break;
      case 'dataset-save': result = store.saveDataset(args[2], JSON.parse(readFileSync(args[0], 'utf8')), Number(args[1])); break;
      case 'dataset-history': result = store.datasetHistory(args[0]); break;
      case 'seed-ecb': result = store.saveDataset(args[0], ecbUsdDataset); break;
      case 'seed-cds': {
        const definition = cdsDatasets.find(item => item.providerCode === args[0]);
        if (!definition) throw new Error('Unsupported CDS issuer');
        result = store.saveDataset(args[1], definition); break;
      }
      case 'csv': result = importCsv(store, { datasetId: args[0], datasetRevision: Number(args[1]), bytes: readFileSync(args[2]), requestId: args[3] }); break;
      case 'manual': result = importManual(store, { datasetId: args[0], datasetRevision: Number(args[1]), rows: JSON.parse(readFileSync(args[2], 'utf8')), requestId: args[3] }); break;
      case 'ecb': result = await collectEcb(store, { datasetId: args[0], datasetRevision: Number(args[1]), from: args[2], to: args[3], requestId: args[4] }); break;
      case 'cds': result = await collectCds(store, { datasetId: args[0], datasetRevision: Number(args[1]), from: args[2], to: args[3], requestId: args[4] }); break;
      case 'series': result = store.series(args[0], args[1]); break;
      case 'history': result = store.observations(args[0]); break;
      case 'receipts': result = store.receipts(args[0]); break;
      case 'receipt': result = store.receipt(args[0]); break;
    }
    console.log(JSON.stringify(result, null, 2));
    if (result?.status === 'failed' || result?.status === 'running') process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    store?.close();
  }
}
