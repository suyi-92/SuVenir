import fs from 'node:fs/promises';import path from 'node:path';import {root} from './lib.mjs';
const dir=path.join(root,'packages/core');
for(const file of ['tokens.css','styles.css'])await fs.copyFile(path.join(dir,'src',file),path.join(dir,'dist',file));
console.log('UI CSS assets copied to dist/.');

await fs.cp(path.join(root,'docs'),path.join(dir,'dist/guidelines'),{recursive:true,filter:p=>!p.includes(path.join('docs','validation'))});
