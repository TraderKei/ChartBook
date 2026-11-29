import { canonical, validateDataset } from '../data/contract.js';
import { normalizeCategories } from '../data/workspace-validation.js';
const conflict = () => Object.assign(new Error('다른 화면에서 구성이 변경됐습니다. 새로고침 후 확인해 주세요.'),{statusCode:409});
const id = value => {if(typeof value!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('잘못된 요청 ID입니다.');};
async function digest(value) {return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(value)))),x=>x.toString(16).padStart(2,'0')).join('');}
export class D1Repository {
  constructor(db,owner) {if(typeof owner!=='string'||!owner) throw new Error('Owner required');this.db=db;this.owner=owner;}
  query(sql,...args) {return this.db.prepare(sql).bind(...args);}
  async workspace() {const row=await this.query('SELECT payload FROM cb_workspace WHERE owner=?',this.owner).first();return row?JSON.parse(row.payload):{revision:0,categories:[]};}
  async datasets() {const {results}=await this.query('SELECT d.payload FROM cb_datasets d WHERE owner=? AND revision=(SELECT MAX(revision) FROM cb_datasets WHERE owner=d.owner AND id=d.id) ORDER BY id',this.owner).all();return results.map(r=>JSON.parse(r.payload));}
  async dataset(key) {const row=await this.query('SELECT payload FROM cb_datasets WHERE owner=? AND id=? ORDER BY revision DESC LIMIT 1',this.owner,key).first();return row?JSON.parse(row.payload):null;}
  async command(commandId,fingerprint) {
    const row=await this.query('SELECT fingerprint,payload FROM cb_commands WHERE owner=? AND id=?',this.owner,commandId).first();
    if(!row)return null;if(row.fingerprint!==fingerprint)throw conflict();return JSON.parse(row.payload);
  }
  async mutate(commandId,input,work) {
    id(commandId);const fingerprint=await digest(input);
    const prior=await this.command(commandId,fingerprint);if(prior)return prior;
    const revision=(await this.query('SELECT revision FROM cb_revision WHERE owner=?',this.owner).first())?.revision||0;
    let prepared;
    try { prepared=await work(); }
    catch(error) { const completed=await this.command(commandId,fingerprint);if(completed)return completed;throw error; }
    const {result,statements}=prepared;
    const guard=crypto.randomUUID();
    try {
      await this.db.batch([
        this.query('INSERT INTO cb_guard(id,ok) SELECT ?, CASE WHEN COALESCE((SELECT revision FROM cb_revision WHERE owner=?),0)=? THEN 1 ELSE 0 END',guard,this.owner,revision),
        ...statements,
        this.query('INSERT INTO cb_commands VALUES(?,?,?,?)',this.owner,commandId,fingerprint,canonical(result)),
        this.query('INSERT INTO cb_revision VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision',this.owner,revision+1),
        this.query('DELETE FROM cb_guard WHERE id=?',guard),
      ]);
    } catch(error) {
      const completed=await this.command(commandId,fingerprint);if(completed)return completed;
      const current=(await this.query('SELECT revision FROM cb_revision WHERE owner=?',this.owner).first())?.revision||0;
      if(current!==revision)throw conflict();
      throw error;
    }
    return result;
  }
  async legacyCommand(kind,commandId,input) {
    const row=await this.query('SELECT fingerprint,payload FROM cb_legacy_commands WHERE owner=? AND kind=? AND id=?',this.owner,kind,commandId).first();
    if(!row)return null;if(row.fingerprint!==await digest(input))throw conflict();return JSON.parse(row.payload);
  }
  async saveDataset(commandId,input,expectedRevision=0) {
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw conflict();
    const data=validateDataset({...input,active:input.active??true});
    const legacy=await this.legacyCommand('dataset',commandId,{dataset:data,expectedRevision});if(legacy)return legacy;
    return this.mutate(commandId,{kind:'dataset',data,expectedRevision},async()=>{
      const previous=await this.dataset(data.id);
      if((previous?.revision||0)!==expectedRevision||data.revision!==expectedRevision+1)throw conflict();
      if(previous) {
        const mutable=new Set(['name','tags','description','active','rights','revision']);
        const identity=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!mutable.has(k)));
        if(canonical(identity(previous))!==canonical(identity(data)))throw new Error('Series definition changes require a new dataset ID');
      }
      return {result:data,statements:[this.query('INSERT INTO cb_datasets VALUES(?,?,?,?)',this.owner,data.id,data.revision,canonical(data))]};
    });
  }
  async saveWorkspace(input) {
    const {commandId,expectedRevision,categories}=input;
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw conflict();
    const legacy=await this.legacyCommand('workspace',commandId,{expectedRevision,categories});if(legacy)return legacy;
    return this.mutate(commandId,{kind:'workspace',expectedRevision,categories},async()=>{
      const previous=await this.workspace();if(previous.revision!==expectedRevision)throw conflict();
      const datasets=await this.datasets();
      const normalized=normalizeCategories(categories,key=>datasets.find(d=>d.id===key));
      const result={revision:expectedRevision+1,categories:normalized};
      return {result,statements:[this.query('INSERT INTO cb_workspace VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,payload=excluded.payload',this.owner,result.revision,canonical(result))]};
    });
  }
}
