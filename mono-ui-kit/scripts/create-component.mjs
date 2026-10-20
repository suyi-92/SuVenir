import fs from 'node:fs/promises';import path from 'node:path';import {root,exists} from './lib.mjs';
try{
 const name=process.argv[2];if(!/^[A-Z][A-Za-z0-9]{2,40}$/.test(name??''))throw new Error('Use a PascalCase component name, e.g. ImportSummary.');
 const destination=path.join(root,'packages/core/src/extensions',name+'.tsx');if(await exists(destination))throw new Error('Component already exists. Extend it rather than creating a parallel copy.');
 const index=path.join(root,'packages/core/src/index.ts');if((await fs.readFile(index,'utf8')).includes(name))throw new Error('A public export with this name may already exist. Check the registry first.');
 await fs.mkdir(path.dirname(destination),{recursive:true});
 await fs.writeFile(destination,`import React from 'react';\nimport {Panel,Text} from '../components.js';\n\nexport interface ${name}Props {\n  title: string;\n  description?: string;\n}\n/** Initial composition; adapt to a concrete need before treating it as a stable API. */\nexport function ${name}({title,description}: ${name}Props) {\n  return <Panel title={title}><Text tone="secondary">{description ?? '待实现的组件内容'}</Text></Panel>;\n}\n`);
 await fs.appendFile(index,`export * from './extensions/${name}.js';\n`);
 const docs=path.join(root,'packages/core/docs/components');await fs.mkdir(docs,{recursive:true});
 await fs.writeFile(path.join(docs,name+'.md'),`# ${name}\n\n状态：新建草案，尚未确认视觉。\n\n## 当前需求\n写明为什么现有组件不能满足，避免平行实现。\n\n## 接口\n参数定义在 ${name}Props；业务数据与副作用留在调用方。\n\n## 验证\n在 ui-lab 的组件实验室添加一个真实使用示例，查看明暗主题、键盘与边界状态。\n`);
 console.log(`Created ${name}, its public export and a focused design note.\nNext: implement the actual requirement and add one example to ComponentsPage. Do not build an entire abstraction hierarchy.`);
}catch(error){console.error(error.message);process.exitCode=1;}
