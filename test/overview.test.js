import test from 'node:test';
import assert from 'node:assert/strict';
import {overviewCards, overviewDatasetIds} from '../src/web/public/overview.js';

const datasets=[{id:'fx',name:'환율',providerCode:'EURUSD',sourceId:'ECB',tags:['유럽']},{id:'rate',name:'금리',sourceId:'manual',active:false}];
const categories=[
  {id:'macro',name:'매크로',archived:false,items:[{id:'a',datasetId:'fx',range:'1m',chart:{indicators:['a']}}]},
  {id:'watch',name:'관심 목록',archived:false,items:[{id:'b',datasetId:'fx',range:'1y',chart:{drawings:['b']}},{id:'c',datasetId:'rate',range:'all'}]},
  {id:'old',name:'보관',archived:true,items:[{id:'d',datasetId:'fx',range:'all'}]},
];
test('overview preserves category/card order and separate settings for repeated datasets',()=>{
  const before=structuredClone(categories),cards=overviewCards(categories,datasets);
  assert.deepEqual(cards.map(card=>card.id),['a','b','c']);
  assert.equal(cards[0].categoryId,'macro');assert.equal(cards[1].categoryName,'관심 목록');
  assert.equal(cards[0].range,'1m');assert.equal(cards[1].range,'1y');
  assert.deepEqual(cards[1].chart.drawings,['b']);
  assert.deepEqual(overviewDatasetIds(cards),['fx','rate']);
  assert.deepEqual(categories,before);assert.notEqual(cards[0],categories[0].items[0]);
});
test('overview searches visible categories and metadata, excluding archived and missing datasets',()=>{
  assert.equal(overviewCards(categories,datasets,' ECB ').length,2);
  assert.equal(overviewCards(categories,datasets,'유럽').length,2);
  assert.deepEqual(overviewCards(categories,datasets,'관심').map(card=>card.id),['b','c']);
  assert.equal(overviewCards(categories,datasets,'보관').length,0);
  assert.equal(overviewCards(categories,[]).length,0);
  assert.deepEqual(overviewDatasetIds(overviewCards(categories,datasets,'EURUSD')),['fx']);
});
