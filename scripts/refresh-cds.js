import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { collectCds } from '../src/data/imports.js';
import { cdsDatasets } from '../src/data/adapters/irates-cds.js';

const store = new ChartbookStore(resolve(process.env.CHARTBOOK_DB || '.chartbook/chartbook.sqlite'));
try {
  const toDate = new Date();
  toDate.setUTCHours(0, 0, 0, 0);
  toDate.setUTCDate(toDate.getUTCDate() + 1);
  const fromDate = new Date(toDate);
  fromDate.setUTCFullYear(fromDate.getUTCFullYear() - 1);
  for (const definition of cdsDatasets) {
    if (!store.dataset(definition.id)) store.saveDataset(`seed-${definition.id}`, definition);
    const receipt = await collectCds(store, {
      requestId: `cds-${definition.providerCode}-${randomUUID()}`,
      datasetId: definition.id, datasetRevision: store.dataset(definition.id).revision,
      from: fromDate.toISOString(), to: toDate.toISOString(),
    });
    console.log(`${definition.providerCode}: ${receipt.status}, new ${receipt.inserted}, duplicates ${receipt.duplicates}${receipt.error ? `, ${receipt.error}` : ''}`);
    if (receipt.status !== 'completed') process.exitCode = 1;
  }
  if (!process.exitCode) {
    const workspace = new WorkspaceRepository(store);
    const current = workspace.read();
    if (!current.categories.some(category => category.id === 'credit-cds')) {
      workspace.save({ commandId: `cds-workspace-${randomUUID()}`, expectedRevision: current.revision,
        categories: [...current.categories, { id: 'credit-cds', name: '기업 신용 · CDS', archived: false,
          items: cdsDatasets.map(definition => ({ id: `credit-${definition.providerCode}`, datasetId: definition.id, range: '1y' })) }] });
    }
  }
} finally {
  store.close();
}
