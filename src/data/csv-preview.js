import { csvObservations, MAX_ROWS } from './csv.js';
import { instant, validateObservation } from './contract.js';

/** Read-only format/value validation. Existing DB revisions are checked on import. */
export function previewCsv(dataset, datasetRevision, bytes, maxRows = MAX_ROWS, now = new Date().toISOString()) {
  if (!dataset?.active || dataset.revision !== datasetRevision) throw new Error('Dataset changed or inactive');
  let rows;
  try { rows = csvObservations(bytes, dataset); }
  catch (error) { return { valid: false, count: 0, errors: [error.message], samples: [] }; }
  if (!rows.length || rows.length > maxRows) return { valid: false, count: rows.length, errors: [`1~${maxRows}개 관측을 입력해 주세요.`], samples: [] };
  const errors = [], samples = [];
  let errorCount = 0;
  for (const [index, row] of rows.entries()) {
    try {
      const normalized = { ...row, observedAt: new Date(instant(row.observedAt)).toISOString(),
        publishedAt: row.publishedAt == null ? null : new Date(instant(row.publishedAt)).toISOString() };
      validateObservation(dataset, { ...normalized, id: `preview-${index}`, datasetId: dataset.id,
        datasetRevision, sourceId: dataset.sourceId, rawReference: 'preview', receivedAt: now, revision: 1 });
      if (samples.length < 10) samples.push(normalized);
    } catch (error) {
      errorCount++;
      if (errors.length < 20) errors.push(`CSV record ${index + 2}: ${error.message}`);
    }
  }
  return { valid: errorCount === 0, count: rows.length, errorCount, errors, samples };
}
