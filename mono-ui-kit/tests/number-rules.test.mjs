import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';

// Exercise the same pure source module used by both controls, without depending
// on a previous build or exporting implementation helpers from the package API.
const source=await fs.readFile(new URL('../packages/core/src/number-rules.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {numberRules,normalizeNumber,stepNumber,parseNumberDraft}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('numeric controls share min-anchored nearest-step rounding, ties towards the larger value, and grid bounds',()=>{
 const rules=numberRules({min:0,max:1,step:.3});
 assert.equal(normalizeNumber(.45,rules),.6);
 assert.equal(normalizeNumber(1,rules),.9);
 assert.equal(normalizeNumber(99,rules),.9);
 assert.equal(normalizeNumber(-10,rules),0);
 assert.equal(normalizeNumber(-.45,numberRules({step:.3})),-.3);
 assert.equal(normalizeNumber(.2,numberRules({min:.1,max:.9,step:.2})),.3);
 assert.equal(normalizeNumber(0,numberRules({max:-.1,step:1})),-1);
});

test('decimal and negative stepping has no visible accumulated binary tails',()=>{
 const rules=numberRules({min:-1,max:1,step:.1});
 let current=-1;
 for(let index=1;index<=20;index++){
  current=stepNumber(current,1,rules);
  assert.equal(String(current),String(Number((-1+index/10).toFixed(1))));
 }
 assert.equal(stepNumber(current,1,rules),1);
 for(let index=19;index>=0;index--){
  current=stepNumber(current,-1,rules);
  assert.equal(String(current),String(Number((-1+index/10).toFixed(1))));
 }
 assert.equal(normalizeNumber(.30000000000000004,rules),.3);
 assert.equal(stepNumber(.31,1,rules),.4);
 assert.equal(stepNumber(.31,-1,rules),.2);
 assert.equal(stepNumber(null,1,rules),-1);
 assert.equal(stepNumber(null,-1,numberRules({step:.1})),0);
});

test('invalid parameters and non-finite controlled values never produce a numeric result',()=>{
 for(const configuration of [{min:NaN},{max:Infinity},{min:2,max:1},{step:0},{step:-1},{step:NaN},{step:Infinity}]){
  const rules=numberRules(configuration);
  assert.equal(rules.valid,false);
  assert.ok(rules.error);
  assert.equal(normalizeNumber(4,rules),null);
  assert.equal(stepNumber(4,1,rules),null);
 }
 const rules=numberRules({});
 for(const value of [NaN,Infinity,-Infinity])assert.equal(normalizeNumber(value,rules),null);
 assert.equal(normalizeNumber(3,rules,Infinity),null);
});

test('stepping normalizes finite drafts before moving from either range endpoint',()=>{
 const rules=numberRules({min:-1,max:1,step:.1});
 assert.equal(stepNumber(2.7,-1,rules),.9);
 assert.equal(stepNumber(2.7,1,rules),1);
 assert.equal(stepNumber(-2.7,1,rules),-.9);
 assert.equal(stepNumber(-2.7,-1,rules),-1);
 const nonAligned=numberRules({min:0,max:1,step:.3});
 assert.equal(stepNumber(2.7,-1,nonAligned),.6);
 assert.equal(stepNumber(-2.7,1,nonAligned),.3);
 assert.equal(stepNumber(Number.MAX_VALUE,-1,rules),.9);
 assert.equal(stepNumber(-Number.MAX_VALUE,1,rules),-.9);
 assert.equal(stepNumber(null,1,rules),-1);
 assert.equal(stepNumber(null,-1,nonAligned),0);
});

test('equal endpoints and a range smaller than one step remain a stable single grid point',()=>{
 for(const rules of [numberRules({min:2,max:2,step:.1}),numberRules({min:2,max:2.1,step:1})]){
  assert.equal(rules.valid,true);
  assert.equal(normalizeNumber(0,rules),2);
  assert.equal(normalizeNumber(9,rules),2);
  assert.equal(stepNumber(2,1,rules),2);
  assert.equal(stepNumber(2,-1,rules),2);
 }
 assert.equal(Object.is(normalizeNumber(-0,numberRules({})),0),true);
});

test('extreme finite values, subnormal steps, and unsafe integers terminate without overflow or throwing',()=>{
 const tiny=numberRules({min:0,max:1,step:Number.MIN_VALUE});
 assert.equal(stepNumber(Number.MIN_VALUE,1,tiny),1e-323);
 assert.equal(normalizeNumber(Number.MAX_VALUE,numberRules({step:1e308})),1e308);
 assert.equal(normalizeNumber(-Number.MAX_VALUE,numberRules({step:1e308})),-1e308);
 assert.equal(normalizeNumber(Number.MAX_VALUE,numberRules({step:Number.MIN_VALUE})),Number.MAX_VALUE);
 assert.equal(normalizeNumber(0,numberRules({min:Number.MAX_VALUE,max:Number.MAX_VALUE})),Number.MAX_VALUE);
 assert.equal(normalizeNumber(1e20,numberRules({step:.1})),1e20);
 assert.equal(stepNumber(1e20,1,numberRules({step:.1})),1e20);
});

test('text parsing distinguishes empty and incomplete drafts from finite decimal values',()=>{
 for(const draft of ['', '  ', '\t'])assert.equal(parseNumberDraft(draft),null);
 for(const draft of ['-', '+', '.', '-.', 'abc', '1px', 'Infinity', '-Infinity', 'NaN', '1e999', '0x10', '1_000', '1,2'])
  assert.equal(parseNumberDraft(draft),undefined,draft);
 for(const [draft,expected] of [['1.',1],['-.25',-.25],['+.5',.5],[' -0.30 ',-.3],['1e2',100],['2.5e-2',.025]])
  assert.equal(parseNumberDraft(draft),expected,draft);
});
