import test from 'node:test';
import assert from 'node:assert/strict';
import {filterRecords,sortProjectRecords} from '../apps/ui-lab/src/model.mjs';

const record=(id,name,updated='2026-10-22',status='active')=>({id,name,updated,status,description:'排序测试',kind:'桌面应用',version:'0.1.0'});
const ids=rows=>rows.map(row=>row.id);

test('project names sort naturally for Chinese and embedded numbers, with stable equal names in both directions',()=>{
 const records=[record('ten','项目10'),record('two-a','项目2'),record('beta','波段'),record('two-b','项目02'),record('alpha','阿尔法')];
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'name',direction:'asc'})),['alpha','beta','two-a','two-b','ten']);
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'name',direction:'desc'})),['ten','two-a','two-b','beta','alpha']);
 const latin=[record('first','Project 2'),record('second','project 02'),record('third','Project 10')];
 assert.deepEqual(ids(sortProjectRecords(latin,{columnKey:'name',direction:'asc'})),['first','second','third']);
 assert.deepEqual(ids(sortProjectRecords(latin,{columnKey:'name',direction:'desc'})),['third','first','second']);
});

test('calendar dates sort chronologically across months and years and preserve ties',()=>{
 const records=[record('newer','项目1','2027-01-01'),record('same-a','项目2','2026-12-31'),record('oldest','项目3','2024-02-29'),record('same-b','项目4','2026-12-31')];
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'updated',direction:'asc'})),['oldest','same-a','same-b','newer']);
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'updated',direction:'desc'})),['newer','same-a','same-b','oldest']);
});

test('invalid and unknown historical date strings stay stable after valid calendar dates in either direction',()=>{
 const records=[record('invalid-leap','项目1','2025-02-29'),record('later','项目2','2026-10-22'),record('unknown','项目3','以前'),record('earlier','项目4','2026-01-01'),record('overflow','项目5','2026-04-31'),record('ambiguous','项目6','01/02/2026')];
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'updated',direction:'asc'})),['earlier','later','invalid-leap','unknown','overflow','ambiguous']);
 assert.deepEqual(ids(sortProjectRecords(records,{columnKey:'updated',direction:'desc'})),['later','earlier','invalid-leap','unknown','overflow','ambiguous']);
});

test('sorting the complete filtered copy does not mutate records or objects and clearing restores default order',()=>{
 const records=Object.freeze([record('ten','项目10'),record('draft','项目0','2026-10-22','draft'),record('two','项目2'),record('one','项目1')].map(Object.freeze));
 const before=JSON.stringify(records);
 const filtered=Object.freeze(filterRecords(records,'项目','active'));
 const sorted=sortProjectRecords(filtered,{columnKey:'name',direction:'asc'});
 assert.deepEqual(ids(sorted),['one','two','ten']);
 assert.notEqual(sorted,filtered);
 assert.equal(sorted[0],records[3]);
 assert.equal(JSON.stringify(records),before);
 assert.deepEqual(ids(filtered),['ten','two','one']);
 const restored=sortProjectRecords(filterRecords(records,'项目','active'),null);
 assert.deepEqual(ids(restored),['ten','two','one']);
 assert.deepEqual(sortProjectRecords(records),records);
 assert.notEqual(sortProjectRecords(records),records);
 assert.deepEqual(sortProjectRecords(records,{columnKey:'unsupported',direction:'asc'}),records);
 assert.deepEqual(sortProjectRecords([],{columnKey:'updated',direction:'asc'}),[]);
});
