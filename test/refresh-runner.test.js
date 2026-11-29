import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshDatasets, requestJson, retryCollectionRequest, receiptPage, cachedRead } from '../src/web/public/refresh-runner.js';

test('refresh continues after transport/receipt failures and collects duplicate cards once', async () => {
  const calls = [], progress = [];
  const results = await refreshDatasets(['a', 'b', 'a', 'c', 'd'], async id => {
    calls.push(id);
    if (id === 'a') throw new Error('연결 실패');
    if (id === 'b') return {status: 'failed', error: '제공자 오류'};
    if (id === 'c') return {status: 'running'};
    return {status: 'completed', inserted: 3};
  }, value => progress.push(value));
  assert.deepEqual(calls, ['a', 'b', 'c', 'd']);
  assert.deepEqual(results.map(item => item.status), ['failed', 'failed', 'failed', 'completed']);
  assert.equal(results[0].error, '연결 실패');
  assert.equal(results[2].receipt.status, 'running');
  assert.equal(results[3].receipt.inserted, 3);
  assert.deepEqual(progress.map(item => item.completed), [0, 1, 2, 3]);
  assert.ok(progress.every(item => item.total === 4));
});

test('lost response retry preserves subpath, request ID, payload and CSRF token', async () => {
  for (const prefix of ['/', '/chartbook/']) {
    const calls = [];
    const result = await requestJson('/api/refresh', {requestId: 'stable-id'}, {
      baseUrl: 'https://example.test' + prefix + 'app.js', csrfToken: 'token',
      fetcher: async (url, options) => {
        calls.push({url: String(url), options: structuredClone(options)});
        if (calls.length === 1) throw new Error('lost response');
        return Response.json({status: 'completed'});
      },
    });
    assert.equal(result.status, 'completed');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(calls[0].url, 'https://example.test' + prefix + 'api/refresh');
    assert.equal(calls[0].options.headers['X-Chartbook-Token'], 'token');
    assert.equal(JSON.parse(calls[0].options.body).requestId, 'stable-id');
  }
});

test('HTTP rejection is not retried and an exhausted transport failure is surfaced', async () => {
  let calls = 0;
  await assert.rejects(requestJson('/api/state', undefined, {
    baseUrl: 'https://example.test/chartbook/app.js', fetcher: async () => {
      calls++; return Response.json({error: '인증 필요'}, {status: 401});
    },
  }), /인증 필요/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(requestJson('/api/state', undefined, {
    baseUrl: 'https://example.test/app.js', fetcher: async () => { calls++; throw new Error('offline'); },
  }), /서버에 연결하지 못했습니다/);
  assert.equal(calls, 2);
});

const retryDataset = {active:true,method:'api',sourceId:'ECB',revision:2};
const retryInput = {requestId:'original',datasetId:'ecb',datasetRevision:2,from:'2026-01-01',to:'2026-02-01'};
test('uncertain outcomes keep original identity while confirmed failures get a fresh request',()=>{
 let ids=0;const newId=()=>{ids++;return 'new-id';};
 for(const result of [{status:'failed',error:'offline'},{status:'failed',receipt:{status:'running'}}]) {
  assert.deepEqual(retryCollectionRequest({...result,request:retryInput},retryDataset,newId),retryInput);
 }
 assert.equal(ids,0);
 const failed={status:'failed',receipt:{status:'failed'},request:retryInput};
 assert.deepEqual(retryCollectionRequest(failed,retryDataset,newId),{...retryInput,requestId:'new-id'});
 assert.equal(ids,1);assert.equal(failed.request.requestId,'original');
});
test('retry excludes successes, inactive data, changed revisions and unsupported sources',()=>{
 const result={status:'failed',request:retryInput};
 for(const dataset of [undefined,{...retryDataset,active:false},{...retryDataset,revision:3},{...retryDataset,method:'manual'},{...retryDataset,sourceId:'OTHER'}]) assert.equal(retryCollectionRequest(result,dataset,()=>{throw new Error('must not allocate');}),null);
 assert.equal(retryCollectionRequest({...result,status:'completed'},retryDataset,()=>''),null);
 assert.equal(retryCollectionRequest({status:'failed'},retryDataset,()=>''),null);
});

test('receipt search combines dataset/status/text and preserves server order without mutating input',()=>{
 const receipts=[{requestId:'new',datasetId:'a',status:'failed',error:'Network FAILED',mode:'api'},{requestId:'old',datasetId:'a',status:'completed',mode:'csv'},{requestId:'unknown',datasetId:'removed',status:'failed',error:'offline'}];
 const before=structuredClone(receipts),datasets=[{id:'a',name:'환율'}];
 assert.deepEqual(receiptPage(receipts,datasets,{datasetId:'a',status:'failed',query:'network'}).items,[receipts[0]]);
 assert.equal(receiptPage(receipts,datasets,{query:' 환율 '}).total,2);
 assert.equal(receiptPage(receipts,datasets,{query:'removed'}).items[0].requestId,'unknown');
 assert.equal(receiptPage(receipts,datasets,{query:'CSV'}).items[0].requestId,'old');
 assert.equal(receiptPage(receipts,datasets,{query:'new'}).items[0].requestId,'new');
 assert.deepEqual(receipts,before);
});
test('receipt pagination clamps after filtering, includes final record, and handles empty matches',()=>{
 const receipts=Array.from({length:51},(_,i)=>({requestId:String(i),datasetId:'a',status:i===50?'failed':'completed'}));
 assert.equal(receiptPage(receipts,[],{page:1}).items.length,25);
 assert.equal(receiptPage(receipts,[],{page:3}).items[0].requestId,'50');
 const filtered=receiptPage(receipts,[],{page:3,status:'failed'});
 assert.equal(filtered.page,1);assert.equal(filtered.total,1);
 assert.deepEqual(receiptPage(receipts,[],{query:'absent',page:99}),{items:[],total:0,page:1,pages:1});
 assert.equal(receiptPage(receipts,[],{page:NaN}).page,1);
});

test('failed cached reads are evicted so the next user action recovers without a page reload', async()=>{
 const cache=new Map();let calls=0;
 const read=async()=>{calls++;if(calls===1)throw new Error('offline');return 'recovered';};
 const first=cachedRead(cache,'series',read),same=cachedRead(cache,'series',read);
 assert.equal(first,same);await assert.rejects(first,/offline/);assert.equal(cache.size,0);
 assert.equal(await cachedRead(cache,'series',read),'recovered');assert.equal(calls,2);
 assert.equal(await cachedRead(cache,'series',read),'recovered');assert.equal(calls,2);
});
test('late failure of an old read does not evict a new cache generation', async()=>{
 const cache=new Map();let reject;
 const old=cachedRead(cache,'series',()=>new Promise((_resolve,fail)=>{reject=fail;}));
 await Promise.resolve();cache.clear();
 const next=cachedRead(cache,'series',async()=>42);reject(new Error('old failure'));
 await assert.rejects(old,/old failure/);assert.equal(await next,42);assert.equal(cache.get('series'),next);
});
