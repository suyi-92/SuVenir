import test from 'node:test';import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {initialRecords,filterRecords,validateName,decodeRecords,isRecord,loadRecords,restoreDefaultRecords,recordsStorageKey} from '../apps/ui-lab/src/model.mjs';
test('initial data are valid and unique',()=>{assert.equal(initialRecords.every(isRecord),true);assert.equal(new Set(initialRecords.map(x=>x.id)).size,initialRecords.length);});
test('name validation trims whitespace',()=>assert.notEqual(validateName('   ',initialRecords),''));
test('name validation detects case-insensitive duplicates',()=>assert.notEqual(validateName('desktop studio',initialRecords),''));
test('name validation accepts a new name',()=>assert.equal(validateName('我的软件',initialRecords),''));
test('name validation rejects overlong names',()=>assert.notEqual(validateName('a'.repeat(41),initialRecords),''));
test('search combines name description and kind',()=>{assert.equal(filterRecords(initialRecords,'文件').length,1);assert.equal(filterRecords(initialRecords,'效率工具').length,2);});
test('status and kind filters combine',()=>assert.equal(filterRecords(initialRecords,'','active','效率工具').length,2));
test('empty results are represented as empty array',()=>assert.deepEqual(filterRecords(initialRecords,'not-found'),[]));
test('only missing storage uses fresh examples; malformed data is rejected',()=>{
 const examples=decodeRecords(null);
 assert.deepEqual(examples,initialRecords);
 assert.notEqual(examples[0],initialRecords[0]);
 assert.throws(()=>decodeRecords('not json'),SyntaxError);
 assert.throws(()=>decodeRecords('[{}]'),/第 1 条/);
 assert.throws(()=>decodeRecords('{}'),/数组/);
});
test('an intentionally empty list is not reset',()=>assert.deepEqual(decodeRecords('[]'),[]));
test('record identities must be nonblank and unique within the archive',()=>{
 for(const id of ['', ' \t\n']){
  assert.equal(isRecord({...initialRecords[0],id}),false);
  assert.throws(()=>decodeRecords(JSON.stringify([{...initialRecords[0],id}])),/第 1 条/);
 }
 const duplicate=[initialRecords[0],{...initialRecords[1],id:initialRecords[0].id}];
 assert.throws(()=>decodeRecords(JSON.stringify(duplicate)),/第 2 条.*ID.*重复/);
 const distinct=[{...initialRecords[0],id:' project '},{...initialRecords[1],id:'project'}];
 assert.deepEqual(decodeRecords(JSON.stringify(distinct)),distinct);
});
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

function storageWith(raw){
 const data=new Map(raw===null?[]:[[recordsStorageKey,raw]]),writes=[];
 return {data,writes,getItem:key=>data.get(key)??null,setItem(key,value){writes.push([key,value]);data.set(key,value);}};
}
test('loading distinguishes first use, valid records and a valid empty archive without writes',()=>{
 for(const [raw,status,records] of [[null,'missing',initialRecords],['[]','ready',[]],[JSON.stringify(initialRecords),'ready',initialRecords]]){
  const storage=storageWith(raw);
  assert.deepEqual(loadRecords(storage),{status,records});
  assert.deepEqual(storage.writes,[]);
 }
});
test('mixed invalid records and broken JSON preserve the complete raw archive',()=>{
 for(const raw of [JSON.stringify([initialRecords[0],{...initialRecords[1],status:'unknown'}]),'{"broken":']){
  const storage=storageWith(raw),loaded=loadRecords(storage);
  assert.equal(loaded.status,'invalid');
  assert.deepEqual(loaded.records,[]);
  assert.equal(loaded.raw,raw);
  assert.ok(loaded.message);
  assert.equal(storage.data.get(recordsStorageKey),raw);
  assert.deepEqual(storage.writes,[]);
 }
});
for(const [label,records] of [
 ['empty ID',[initialRecords[0],{...initialRecords[1],id:''}]],
 ['whitespace ID',[initialRecords[0],{...initialRecords[1],id:' \t\n'}]],
 ['duplicate ID',[initialRecords[0],{...initialRecords[1],id:initialRecords[0].id}]],
]){
 test(`${label} protects the entire archive and explicit recovery backs up its exact text`,()=>{
  const raw=JSON.stringify(records,null,2),storage=storageWith(raw),loaded=loadRecords(storage);
  assert.equal(loaded.status,'invalid');
  assert.deepEqual(loaded.records,[]);
  assert.equal(loaded.raw,raw);
  assert.ok(loaded.message);
  assert.equal(storage.data.get(recordsStorageKey),raw);
  assert.deepEqual(storage.writes,[]);
  const result=restoreDefaultRecords(loaded,storage);
  assert.equal(result.ok,true);
  assert.equal(storage.data.get(result.backupKey),raw);
  assert.deepEqual(storage.writes.map(([key])=>key),[result.backupKey,recordsStorageKey]);
  assert.deepEqual(loadRecords(storage),{status:'ready',records:initialRecords});
 });
}
test('read failure is distinct from first use and cannot reset an unknown archive',()=>{
 const storage={getItem(){throw new Error('Injected read failure');},setItem(){assert.fail('must not write');}};
 const loaded=loadRecords(storage);
 assert.deepEqual(loaded,{status:'read-error',records:[],message:'Injected read failure'});
 assert.equal(restoreDefaultRecords(loaded,storage).ok,false);
});
test('explicit restore keeps the exact malformed archive before writing defaults',()=>{
 const raw=JSON.stringify([initialRecords[0],{illegal:true}]),storage=storageWith(raw);
 const result=restoreDefaultRecords(loadRecords(storage),storage);
 assert.equal(result.ok,true);
 assert.equal(storage.data.get(result.backupKey),raw);
 assert.deepEqual(storage.writes.map(([key])=>key),[result.backupKey,recordsStorageKey]);
 assert.deepEqual(loadRecords(storage),{status:'ready',records:initialRecords});
});
test('failed backup never replaces the original archive',()=>{
 const storage=storageWith('broken'),loaded=loadRecords(storage);
 storage.setItem=()=>{throw new Error('Injected backup failure');};
 const result=restoreDefaultRecords(loaded,storage);
 assert.equal(result.ok,false);
 assert.match(result.message,/backup failure/);
 assert.equal(result.backupKey,undefined);
 assert.equal(storage.data.get(recordsStorageKey),'broken');
});
test('failed default write keeps both original and completed backup',()=>{
 const storage=storageWith('broken'),loaded=loadRecords(storage),setItem=storage.setItem.bind(storage);
 storage.setItem=(key,value)=>{if(key===recordsStorageKey)throw new Error('Injected default write failure');setItem(key,value);};
 const result=restoreDefaultRecords(loaded,storage);
 assert.equal(result.ok,false);
 assert.match(result.message,/default write failure/);
 assert.equal(storage.data.get(result.backupKey),'broken');
 assert.equal(storage.data.get(recordsStorageKey),'broken');
});
test('restore refuses an archive changed after the failed load',()=>{
 const storage=storageWith('broken'),loaded=loadRecords(storage);
 storage.data.set(recordsStorageKey,'[]');
 const result=restoreDefaultRecords(loaded,storage);
 assert.equal(result.ok,false);
 assert.match(result.message,/已变化/);
 assert.equal(storage.data.get(recordsStorageKey),'[]');
 assert.deepEqual(storage.writes,[]);
});
