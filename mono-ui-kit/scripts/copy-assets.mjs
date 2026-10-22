import fs from 'node:fs/promises';import path from 'node:path';import {root} from './lib.mjs';
const dir=path.join(root,'packages/core');
for(const file of ['tokens.css','styles.css'])await fs.copyFile(path.join(dir,'src',file),path.join(dir,'dist',file));
console.log('UI CSS assets copied to dist/.');

// Ship maintained consumer guidance, not source handoffs, audits or validation logs.
const guidelines=path.join(dir,'dist','guidelines');
const dist=await fs.realpath(path.join(dir,'dist'));
if(path.dirname(path.resolve(guidelines))!==dist)throw new Error('Unexpected guidelines output path.');
await fs.rm(guidelines,{recursive:true,force:true});
await fs.mkdir(guidelines,{recursive:true});
for(const file of ['ARCHITECTURE.md','DECISIONS.md','DESIGN.md','FILES.md','SOURCES.md','TESTING.md','VERSIONING.md','VISUAL_REVIEW.md','WORKFLOW.md','visual-review.json']){
 await fs.copyFile(path.join(root,'docs',file),path.join(guidelines,file));
}
