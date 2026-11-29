import { canonical } from './contract.js';
import { hash } from './store.js';
import { normalizeCategories } from './workspace-validation.js';

function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('잘못된 항목 ID입니다.');
  return value;
}

export class WorkspaceRepository {
  constructor(store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS chartbook_workspace (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chartbook_commands (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL);`);
  }

  read() {
    const row = this.store.db.prepare('SELECT payload FROM chartbook_workspace WHERE id=1').get();
    return row ? JSON.parse(row.payload) : { revision: 0, categories: [] };
  }

  save({ commandId, expectedRevision, categories }) {
    id(commandId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('잘못된 저장 버전입니다.');
    const fingerprint = hash(canonical({ expectedRevision, categories }));
    return this.store.transaction(() => {
      const prior = this.store.db.prepare('SELECT * FROM chartbook_commands WHERE id=?').get(commandId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new Error('같은 저장 요청의 내용이 다릅니다.');
        return JSON.parse(prior.payload);
      }
      if (this.read().revision !== expectedRevision) {
        const error = new Error('다른 화면에서 구성이 변경됐습니다. 새로 불러온 구성을 확인하고 다시 시도해 주세요.');
        error.statusCode = 409;
        throw error;
      }
      const normalized = normalizeCategories(categories, id => this.store.dataset(id));
      const result = { revision: expectedRevision + 1, categories: normalized };
      this.store.db.prepare('INSERT INTO chartbook_workspace VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload')
        .run(result.revision, canonical(result));
      this.store.db.prepare('INSERT INTO chartbook_commands VALUES(?,?,?)').run(commandId, fingerprint, canonical(result));
      return result;
    });
  }
}
