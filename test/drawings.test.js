import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDrawings, drawingStatus, translateDrawing, segments } from '../src/chart/drawings.js';
import { defaultSettings, validateSettings } from '../src/chart/engine.js';
import { ChartbookStore } from '../src/data/store.js';
import { WorkspaceRepository } from '../src/data/workspace.js';
import { ecbUsdDataset } from '../src/data/adapters/ecb.js';
const bars = Array.from({length:6},(_,i)=>({period:`2026-01-0${i+1}`,observedAt:`2026-01-0${i+1}T00:00:00Z`,status:'observed'}));
const point=(i,value)=>({key:bars[i].observedAt,value});
const drawing = (extra={})=>({id:'line1',version:1,kind:'line',axis:'price',interval:'native',scale:'linear',transform:'v1',adjustment:'raw',color:'#123456',width:2,extend:'none',points:[point(1,10),point(3,20)],...extra});
const dataset={kind:'scalar',frequency:'daily',transformVersion:'v1',adjustment:'raw'};
const model={bars,settings:defaultSettings()};
test('drawing validation rejects malformed, duplicate and unsafe coordinates',()=>{
  assert.deepEqual(validateDrawings([drawing()]),[drawing()]);
  for(const d of [drawing({points:[point(1,1),point(1,2)]}),drawing({points:[point(1,NaN),point(2,3)]}),drawing({scale:'log',points:[point(1,0),point(2,1)]}),drawing({width:7}),drawing({axis:'other'}),drawing({kind:'channel'})]) assert.throws(()=>validateDrawings([d]));
  assert.throws(()=>validateDrawings([drawing(),drawing()]));
  assert.throws(()=>validateDrawings([drawing({id:undefined})]));
  assert.throws(()=>validateDrawings(Array(101).fill(drawing())));
});
test('line extension and channel use data-space slope and width',()=>{
  const d=drawing({kind:'channel',extend:'both',points:[point(1,10),point(3,20),point(2,21)]});
  assert.deepEqual(segments(d,bars,0,5),[[{index:0,value:5},{index:5,value:30}],[{index:0,value:11},{index:5,value:36}]]);
  const reversed=drawing({points:[point(3,20),point(1,10)],extend:'right'});
  assert.deepEqual(segments(reversed,bars,0,5)[0],[{index:1,value:10},{index:5,value:30}]);
});
test('translation preserves linear distance and log ratio and rejects out-of-range moves',()=>{
  const d=drawing(); const moved=translateDrawing(d,bars,1,3);
  assert.deepEqual(moved.points,[point(2,13),point(4,23)]);
  assert.deepEqual(d.points,[point(1,10),point(3,20)]);
  assert.equal(translateDrawing(d,bars,-2,0),null);
  const log=translateDrawing(drawing({scale:'log'}),bars,0,Math.log(2));
  assert.ok(Math.abs(log.points[0].value-20)<1e-10);
  assert.ok(Math.abs(log.points[1].value-40)<1e-10);
});
test('drawing anchors survive prepended history, flag disappeared bars and isolate axis context',()=>{
  assert.equal(drawingStatus(drawing(),model,dataset),'');
  assert.equal(drawingStatus(drawing(),{...model,bars:[{...bars[0],observedAt:'2025-12-31T00:00:00Z'},...bars]},dataset),'');
  assert.match(drawingStatus(drawing(),{...model,bars:bars.filter((_,i)=>i!==1)},dataset),/확인 필요/);
  assert.match(drawingStatus(drawing(),{...model,settings:{...model.settings,scale:'log'}},dataset),/숨김/);
  assert.match(drawingStatus(drawing(),model,{...dataset,transformVersion:'v2'}),/숨김/);
});
test('drawing coordinates persist per card and invalid updates are atomic',t=>{
  const store=new ChartbookStore(':memory:');t.after(()=>store.close());store.saveDataset('create',ecbUsdDataset);
  const repo=new WorkspaceRepository(store);
  const chart=validateSettings(ecbUsdDataset,{...defaultSettings(),drawings:[drawing()]});
  const categories=[{id:'a',name:'FX',archived:false,items:[{id:'one',datasetId:ecbUsdDataset.id,range:'all',chart},{id:'two',datasetId:ecbUsdDataset.id,range:'all'}]}];
  repo.save({commandId:'save',expectedRevision:0,categories});
  assert.deepEqual(new WorkspaceRepository(store).read().categories[0].items[0].chart.drawings,[drawing()]);
  assert.equal(repo.read().categories[0].items[1].chart,undefined);
  categories[0].items[0].chart.drawings[0].points[0].value=Infinity;
  assert.throws(()=>repo.save({commandId:'bad',expectedRevision:1,categories}));
  assert.equal(repo.read().revision,1);
});
