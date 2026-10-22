import test from 'node:test';import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {initialRecords,filterRecords,validateName,decodeRecords,isRecord} from '../apps/ui-lab/src/model.mjs';
test('initial data are valid and unique',()=>{assert.equal(initialRecords.every(isRecord),true);assert.equal(new Set(initialRecords.map(x=>x.id)).size,initialRecords.length);});
test('name validation trims whitespace',()=>assert.notEqual(validateName('   ',initialRecords),''));
test('name validation detects case-insensitive duplicates',()=>assert.notEqual(validateName('desktop studio',initialRecords),''));
test('name validation accepts a new name',()=>assert.equal(validateName('我的软件',initialRecords),''));
test('name validation rejects overlong names',()=>assert.notEqual(validateName('a'.repeat(41),initialRecords),''));
test('search combines name description and kind',()=>{assert.equal(filterRecords(initialRecords,'文件').length,1);assert.equal(filterRecords(initialRecords,'效率工具').length,2);});
test('status and kind filters combine',()=>assert.equal(filterRecords(initialRecords,'','active','效率工具').length,2));
test('empty results are represented as empty array',()=>assert.deepEqual(filterRecords(initialRecords,'not-found'),[]));
test('null or corrupted storage falls back safely',()=>{assert.equal(decodeRecords(null).length,7);assert.equal(decodeRecords('not json').length,7);assert.equal(decodeRecords('[{}]').length,7);});
test('an intentionally empty list is not reset',()=>assert.deepEqual(decodeRecords('[]'),[]));
test('local dates cover positive and negative UTC offsets, month/year boundaries and daytime',()=>{
 const moduleUrl=new URL('../apps/ui-lab/src/model.mjs',import.meta.url).href;
 for(const [zone,examples] of [
  ['Asia/Shanghai',[
   ['2026-12-31T16:15:00Z','2027-01-01'],['2026-02-28T16:05:00Z','2026-03-01'],['2026-10-21T04:00:00Z','2026-10-21'],
  ]],
  ['America/Los_Angeles',[
   ['2027-01-01T03:15:00Z','2026-12-31'],['2026-03-01T03:15:00Z','2026-02-28'],['2026-10-21T19:00:00Z','2026-10-21'],
  ]],
 ]){
  const source=`import {formatLocalDate} from ${JSON.stringify(moduleUrl)};console.log(JSON.stringify(${JSON.stringify(examples.map(([instant])=>instant))}.map(instant=>formatLocalDate(new Date(instant)))));`;
  const result=execFileSync(process.execPath,['--input-type=module','-e',source],{env:{...process.env,TZ:zone},encoding:'utf8'});
  assert.deepEqual(JSON.parse(result),examples.map(([,expected])=>expected));
 }
});
test('reading historical records preserves their date strings',()=>{
 const historical=[{...initialRecords[0],updated:'2020-12-31'}];
 assert.deepEqual(decodeRecords(JSON.stringify(historical)),historical);
});
