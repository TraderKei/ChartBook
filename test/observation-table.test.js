import test from 'node:test';
import assert from 'node:assert/strict';
import { observationPage } from '../src/web/public/observation-table.js';

const rows = [
  {period:'2025-01-01',observedAt:'2025-01-01T00:00:00.000Z',status:'observed',sourceId:'Example',revision:2,values:{value:'12345678901234567890.00100'}},
  {period:'2025-01-02',observedAt:'2025-01-02T00:00:00.000Z',status:'missing',sourceId:'Example',values:null},
  {period:'2025-01-03',observedAt:'2025-01-03T00:00:00.000Z',status:'observed',sourceId:'Other',values:{value:'0'}},
];
test('observation table filters inclusively and preserves exact numbers and source rows',()=>{
  const before=structuredClone(rows);
  const all=observationPage(rows);
  assert.equal(all.items[0].period,'2025-01-03');
  assert.equal(all.items[2].values.value,'12345678901234567890.00100');
  assert.equal(all.items[2].revision,2);
  assert.deepEqual(observationPage(rows,{from:'2025-01-02',to:'2025-01-02',status:'missing'}).items,[rows[1]]);
  assert.equal(observationPage(rows,{query:' EXAMPLE ',status:'observed'}).total,1);
  assert.equal(observationPage(rows,{query:'12345678901234567890.00100'}).total,1);
  assert.equal(observationPage(rows,{status:'missing'}).items[0].values,null);
  assert.deepEqual(rows,before);
});
test('observation table handles empty/invalid date ranges and clamps pages after filtering',()=>{
  const many=Array.from({length:51},(_,i)=>({...rows[0],id:String(i)}));
  assert.equal(observationPage(many,{page:3}).items.length,1);
  assert.equal(observationPage(many,{page:99}).page,3);
  assert.equal(observationPage(many,{page:3,status:'missing'}).page,1);
  assert.equal(observationPage([]).pages,1);
  assert.match(observationPage(rows,{from:'2025-01-03',to:'2025-01-01'}).error,/시작일/);
  assert.equal(observationPage(rows,{from:'2025-01-03',to:'2025-01-01'}).items.length,0);
});
