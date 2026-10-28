import test from 'node:test';
import assert from 'node:assert/strict';
import {filterRecords,paginateProjectRecords,sortProjectRecords} from '../apps/ui-lab/src/model.mjs';

const record=(number,status='active')=>({id:`project-${number}`,name:`项目${number}`,status,updated:'2026-10-22',description:'分页测试',kind:'桌面应用',version:'0.1.0'});
const ids=rows=>rows.map(row=>row.id);

test('project pagination returns empty, single, full, and partial pages without changing input',()=>{
 const records=Object.freeze(Array.from({length:23},(_,index)=>Object.freeze(record(index+1))));
 assert.deepEqual(paginateProjectRecords([],3,10),{page:1,rows:[]});
 assert.deepEqual(paginateProjectRecords(records.slice(0,3),5,10),{page:1,rows:records.slice(0,3)});
 assert.deepEqual(ids(paginateProjectRecords(records,2,10).rows),Array.from({length:10},(_,index)=>`project-${index+11}`));
 const last=paginateProjectRecords(records,3,10);
 assert.equal(last.page,3);
 assert.deepEqual(ids(last.rows),['project-21','project-22','project-23']);
 assert.notEqual(paginateProjectRecords(records,1,50).rows,records);
 assert.equal(records.length,23);
 assert.equal(records[0].id,'project-1');
});

test('last page converges after deleting its final row, filtering, and deleting all records',()=>{
 const records=Array.from({length:11},(_,index)=>record(index+1,index<3?'draft':'active'));
 assert.deepEqual(ids(paginateProjectRecords(records,2,10).rows),['project-11']);
 const deleted=records.filter(row=>row.id!=='project-11');
 assert.deepEqual(paginateProjectRecords(deleted,2,10),{page:1,rows:deleted});
 const filtered=filterRecords(records,'','draft');
 assert.deepEqual(paginateProjectRecords(filtered,2,10),{page:1,rows:filtered});
 assert.deepEqual(paginateProjectRecords([],1,10),{page:1,rows:[]});
 assert.equal(records.length,11);
});

test('filtering and full-result stable sorting happen before slicing, and clearing sort restores default pages',()=>{
 const records=Object.freeze([record(10),record(2),record(99,'archived'),record(1),{...record(20),name:'项目02'},record(3)]);
 const filtered=filterRecords(records,'','active');
 const sorted=sortProjectRecords(filtered,{columnKey:'name',direction:'asc'});
 assert.deepEqual(ids(paginateProjectRecords(sorted,1,2).rows),['project-1','project-2']);
 assert.deepEqual(ids(paginateProjectRecords(sorted,2,2).rows),['project-20','project-3']);
 assert.deepEqual(ids(paginateProjectRecords(sorted,3,2).rows),['project-10']);
 const defaultOrder=sortProjectRecords(filtered,null);
 assert.deepEqual(ids(paginateProjectRecords(defaultOrder,1,2).rows),['project-10','project-2']);
 assert.deepEqual(ids(records),['project-10','project-2','project-99','project-1','project-20','project-3']);
});

test('out-of-range and nonfinite page inputs settle on a usable range',()=>{
 const records=Array.from({length:23},(_,index)=>record(index+1));
 assert.equal(paginateProjectRecords(records,99,10).page,3);
 for(const page of [-1,0,NaN,Infinity])assert.equal(paginateProjectRecords(records,page,10).page,1);
 assert.equal(paginateProjectRecords(records,2.8,10).page,2);
 for(const pageSize of [-1,0,NaN,Infinity])assert.equal(paginateProjectRecords(records,1,pageSize).rows.length,10);
});
