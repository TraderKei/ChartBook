import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonical, validateDataset, validateObservation, seriesAsOf } from './contract.js';
import { MAX_BYTES, MAX_ROWS } from './csv.js';

export function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('Invalid identifier');
}

function parse(row) { return row ? JSON.parse(row.payload) : null; }

function semantic(observation) {
  return canonical({ period: observation.period, observedAt: observation.observedAt,
    publishedAt: observation.publishedAt, status: observation.status, values: observation.values });
}

/** Local single-owner repository. All writes serialize through SQLite transactions. */
export class ChartbookStore {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS datasets (
        id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(id, revision));
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS raw_objects (
        sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS imports (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS observations (
        id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, dataset_revision INTEGER NOT NULL,
        period TEXT NOT NULL, observed_at TEXT NOT NULL, revision INTEGER NOT NULL,
        raw_hash TEXT NOT NULL REFERENCES raw_objects(sha256), payload TEXT NOT NULL,
        UNIQUE(dataset_id, period, observed_at, revision),
        FOREIGN KEY(dataset_id,dataset_revision) REFERENCES datasets(id,revision));`);
  }

  close() { this.db.close(); }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  dataset(id) {
    return parse(this.db.prepare('SELECT payload FROM datasets WHERE id=? ORDER BY revision DESC LIMIT 1').get(id));
  }

  datasets({ query = '', assetClass, active } = {}) {
    const rows = this.db.prepare(`SELECT d.payload FROM datasets d
      WHERE revision=(SELECT MAX(revision) FROM datasets WHERE id=d.id) ORDER BY id`).all();
    return rows.map(parse).filter(dataset =>
      (!assetClass || dataset.assetClass === assetClass) &&
      (active === undefined || dataset.active === active) &&
      `${dataset.id} ${dataset.name} ${dataset.market} ${dataset.sourceId} ${(dataset.tags ?? []).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  }

  datasetHistory(id) {
    return this.db.prepare('SELECT payload FROM datasets WHERE id=? ORDER BY revision').all(id).map(parse);
  }

  saveDataset(commandId, input, expectedRevision = 0) {
    identifier(commandId);
    identifier(input.id);
    const dataset = validateDataset({ ...input, active: input.active ?? true });
    const fingerprint = hash(canonical({ dataset, expectedRevision }));
    return this.transaction(() => {
      const command = this.db.prepare('SELECT * FROM commands WHERE id=?').get(commandId);
      if (command) {
        if (command.fingerprint !== fingerprint) throw new Error('Command ID conflict');
        return parse(command);
      }
      const previous = this.dataset(dataset.id);
      if ((previous?.revision ?? 0) !== expectedRevision || dataset.revision !== expectedRevision + 1) throw new Error('Dataset revision conflict');
      // Changing a series meaning requires a new dataset, preserving existing chart coordinates.
      if (previous) {
        const mutable = new Set(['name', 'tags', 'description', 'active', 'rights', 'revision']);
        const identity = value => Object.fromEntries(Object.entries(value).filter(([key]) => !mutable.has(key)));
        if (canonical(identity(previous)) !== canonical(identity(dataset))) throw new Error('Series definition changes require a new dataset ID');
      }
      this.db.prepare('INSERT INTO datasets VALUES(?,?,?)').run(dataset.id, dataset.revision, canonical(dataset));
      this.db.prepare('INSERT INTO commands VALUES(?,?,?)').run(commandId, fingerprint, canonical(dataset));
      return dataset;
    });
  }

  receipt(id) { return parse(this.db.prepare('SELECT payload FROM imports WHERE id=?').get(id)); }

  receipts(datasetId) {
    const rows = this.db.prepare('SELECT payload FROM imports ORDER BY rowid DESC').all().map(parse);
    return rows.filter(row => !datasetId || row.datasetId === datasetId);
  }

  beginImport(request) {
    identifier(request.requestId);
    const fingerprint = hash(canonical(request));
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM imports WHERE id=?').get(request.requestId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Import ID conflict');
        return { fresh: false, receipt: parse(existing) };
      }
      const dataset = this.dataset(request.datasetId);
      if (!dataset || dataset.revision !== request.datasetRevision) throw new Error('Dataset revision conflict');
      if (!dataset.active) throw new Error('Dataset is inactive');
      const receipt = { ...request, status: 'running', startedAt: new Date().toISOString(), inserted: 0, duplicates: 0, rawHash: null };
      this.db.prepare('INSERT INTO imports VALUES(?,?,?)').run(request.requestId, fingerprint, canonical(receipt));
      return { fresh: true, receipt };
    });
  }

  updateReceipt(receipt) {
    this.db.prepare('UPDATE imports SET payload=? WHERE id=?').run(canonical(receipt), receipt.requestId);
    return receipt;
  }

  saveRaw(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BYTES) throw new Error('Invalid raw object size');
    const digest = hash(bytes);
    this.db.prepare('INSERT INTO raw_objects VALUES(?,?) ON CONFLICT DO NOTHING').run(digest, bytes);
    return digest;
  }

  raw(digest) {
    const row = this.db.prepare('SELECT bytes FROM raw_objects WHERE sha256=?').get(digest);
    if (!row || hash(row.bytes) !== digest) throw new Error('Raw object missing or hash mismatch');
    return Buffer.from(row.bytes);
  }

  failImport(requestId, message, bytes) {
    return this.transaction(() => {
      const receipt = this.receipt(requestId);
      if (!receipt || receipt.status !== 'running') throw new Error('Import is not running');
      const rawHash = bytes ? this.saveRaw(bytes) : null;
      return this.updateReceipt({ ...receipt, status: 'failed', error: message, rawHash, finishedAt: new Date().toISOString() });
    });
  }

  commitImport(requestId, bytes, rows, receivedAt) {
    return this.transaction(() => {
      const receipt = this.receipt(requestId);
      if (!receipt || receipt.status !== 'running') throw new Error('Import is not running');
      const dataset = this.dataset(receipt.datasetId);
      if (!dataset.active || dataset.revision !== receipt.datasetRevision) throw new Error('Dataset changed during import');
      if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Error('Invalid observation count');
      const rawHash = this.saveRaw(bytes);
      let inserted = 0;
      let duplicates = 0;
      for (const [index, row] of rows.entries()) {
        try {
          const previous = parse(this.db.prepare(`SELECT payload FROM observations
            WHERE dataset_id=? AND period=? AND observed_at=? ORDER BY revision DESC LIMIT 1`)
            .get(dataset.id, row.period, row.observedAt));
          const revision = (previous?.revision ?? 0) + 1;
          const observation = validateObservation(dataset, {
            id: hash(`${requestId}/${index}`), datasetId: dataset.id, datasetRevision: dataset.revision,
            sourceId: dataset.sourceId, rawReference: rawHash, receivedAt, revision,
            period: row.period, observedAt: row.observedAt, publishedAt: row.publishedAt ?? null,
            status: row.status ?? 'observed', values: row.values,
          });
          if (previous && semantic(previous) === semantic(observation)) { duplicates++; continue; }
          if (previous && (row.expectedRevision !== previous.revision)) throw new Error('Observation revision conflict; provide expectedRevision to correct');
          if (!previous && (row.expectedRevision ?? 0) !== 0) throw new Error('Observation does not exist');
          this.db.prepare('INSERT INTO observations VALUES(?,?,?,?,?,?,?,?)').run(
            observation.id, dataset.id, dataset.revision, observation.period, observation.observedAt,
            revision, rawHash, canonical(observation));
          inserted++;
        } catch (error) {
          throw new Error(`Observation ${index + 1}: ${error.message}`);
        }
      }
      return this.updateReceipt({ ...receipt, status: 'completed', rawHash, inserted, duplicates, finishedAt: receivedAt });
    });
  }

  observations(datasetId) {
    return this.db.prepare('SELECT payload FROM observations WHERE dataset_id=? ORDER BY observed_at,revision').all(datasetId).map(parse);
  }

  series(datasetId, cutoff = new Date().toISOString()) {
    return seriesAsOf(this.observations(datasetId), datasetId, cutoff);
  }
}
