import fs from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve('preview/finish-20261021');
const before=JSON.parse(await fs.readFile(path.join(root,'before/measurements.json'),'utf8'));
const after=JSON.parse(await fs.readFile(path.join(root,'after/measurements.json'),'utf8'));
const names={'projects':'项目列表','projects-minimum':'960 × 680 列表','projects-compact':'紧凑列表','detail':'详情侧层','create-select':'弹窗内 Select：勾号与另一活动项','settings':'设置：关闭与开启的开关','settings-failed':'保存失败','settings-return':'保存失败后跨页返回','buttons-short':'普通短按钮与图标按钮','buttons-long-focus':'长文案与键盘焦点','buttons-220-focus':'220px 按钮边界与焦点','toggle-states-focus':'四种开关状态与键盘焦点','projects-long':'长中文 / 连续英文名称与说明','projects-long-compact':'紧凑列表：长名称与说明'};
const label=file=>`${names[file.replace(/-(light|dark)\.png$/,'')]??file} · ${file.endsWith('-dark.png')?'深色':'浅色'}`;
for(const [phase,report] of [['before',before],['after',after]])for(const shot of report.screenshots){
 const bytes=await fs.readFile(path.join(root,phase,shot.file));
 if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw new Error(`Not PNG: ${phase}/${shot.file}`);
 if(bytes.readUInt32BE(16)!==shot.viewport.width||bytes.readUInt32BE(20)!==shot.viewport.height)throw new Error(`Wrong size: ${phase}/${shot.file}`);
}
const pairs=before.screenshots.map(shot=>{
 const matching=after.screenshots.find(after=>after.file===shot.file);
 if(!matching||JSON.stringify(matching.viewport)!==JSON.stringify(shot.viewport))throw new Error(`Unmatched capture: ${shot.file}`);
 return `<section><h2>${label(shot.file)}</h2><div class="pair">${['before','after'].map((phase,index)=>`<figure><figcaption>${index?'修改后':'修改前'} · ${shot.viewport.width} × ${shot.viewport.height}</figcaption><a href="${phase}/${shot.file}"><img loading="lazy" src="${phase}/${shot.file}" alt="${label(shot.file)} ${phase}"></a></figure>`).join('')}</div></section>`;
});
const extras=after.screenshots.filter(shot=>!before.screenshots.some(before=>before.file===shot.file));
const extraHtml=extras.map(shot=>`<section><h2>${label(shot.file)}</h2><p>修改后补充 · 完整应用${shot.sample?.includes('synthetic')?' · 隔离会话额外加入两条长文本探针，原有 7 条示例保持不变':''}</p><a href="after/${shot.file}"><img loading="lazy" src="after/${shot.file}" alt="${label(shot.file)}"></a></section>`).join('\n');
await fs.writeFile(path.join(root,'index.html'),`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mono UI · 小范围精修与功能收尾</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fafafa;color:#252525;font:14px/1.6 system-ui,'Microsoft YaHei',sans-serif}main{max-width:1760px;margin:auto;padding:32px}h1{font-size:24px}h2{font-size:16px}p,figcaption{color:#646464}a{color:inherit}img{display:block;width:100%;height:auto;border:1px solid #ddd}section{margin:32px 0 48px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}figure{margin:0;min-width:0}figcaption{margin-bottom:8px}table{border-collapse:collapse}td,th{padding:8px 16px;border:1px solid #ddd;text-align:left}:focus-visible{outline:2px solid #737373;outline-offset:3px}@media(max-width:900px){.pair{grid-template-columns:1fr}main{padding:20px}}</style>
<main><h1>Mono UI · 小范围精修与功能收尾</h1><p>${pairs.length} 组同条件前后对比，${extras.length} 张修改后边界补充。全部为当前完整 Workbench 的 Chromium 截图，React / Radix 与真实 localStorage；窗口、主题、原有 7 条示例数据和截图操作保持一致。点击图片查看原尺寸。</p><p>本轮图片逐一校验 PNG 签名与尺寸；未使用离线 HTML 或组件替身。边界补充也是完整应用内的组件实验室或列表。浏览器截图不代表 Windows 窗口截图，视觉待用户确认。</p>
<table><tr><th>行为</th><th>修改前</th><th>修改后</th></tr><tr><td>紧凑列表行高</td><td>64 → 56px</td><td>64 → 56px</td></tr><tr><td>普通按钮 / 输入 / Select 高度</td><td>36 → 32px</td><td>36 → 36px</td></tr><tr><td>新建弹窗输入高度</td><td>36 → 32px</td><td>36 → 36px</td></tr><tr><td>保存失败后返回设置可重试</td><td>否</td><td>是</td></tr><tr><td>项目名称 / 说明</td><td>14/22 · 14/22</td><td>14/22 · 13/20，间隔 2px</td></tr></table>
<p><a href="before/measurements.json">修改前测量</a> · <a href="after/measurements.json">修改后测量</a> · <a href="verify.log">本轮 verify</a> · <a href="e2e.log">本轮 E2E</a> · <a href="ui-check-strict.log">严格复用检查</a> · 唯一验证状态入口：工程 docs/VALIDATION.md</p>
<p>保存失败仅在隔离测试会话定向注入；未写入的设置不保证重启恢复。名称保持原字重，没有改字体。历史原生 JPEG 在前一轮目录中改正后缀与尺寸读取，原字节未重编码。</p>${pairs.join('\n')}<h1>修改后边界补充</h1>${extraHtml}</main></html>`);
console.log(JSON.stringify({pairs:pairs.length,extras:extras.length,pngFilesChecked:before.screenshots.length+after.screenshots.length,browserErrors:[...before.errors,...after.errors]},null,2));
