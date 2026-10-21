import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.dirname(fileURLToPath(import.meta.url));
const before=JSON.parse(await fs.readFile(path.join(root,'before/measurements.json'),'utf8'));
const after=JSON.parse(await fs.readFile(path.join(root,'after/measurements.json'),'utf8'));
const names={
 'projects':'项目列表','projects-select':'项目筛选菜单','detail':'详情侧层','delete-confirmation':'嵌套删除确认',
 'settings':'设置页','settings-invalid':'设置校验与焦点','settings-dirty':'设置待保存','settings-save-failed':'设置保存失败','settings-saved':'设置保存成功',
 'components':'完整组件实验室','button-states':'按钮状态与加载','button-pressed':'按钮按下状态',
 'fields-mouse-focus':'输入鼠标聚焦','fields-keyboard-focus':'输入键盘聚焦','fields-invalid-focus':'输入错误、只读与禁用','fields-select':'字段展开菜单',
 'create-dialog':'新建弹窗','create-dialog-invalid':'新建校验','create-dialog-select':'新建弹窗展开 Select','create-dialog-selected':'新建选择结果',
 'projects-minimum':'窄窗口项目列表','detail-minimum':'窄窗口详情','delete-confirmation-minimum':'窄窗口嵌套确认',
 'settings-minimum':'窄窗口设置','settings-minimum-actions':'窄窗口设置操作区','create-dialog-minimum':'窄窗口新建',
 'long-dialog-minimum':'长弹窗滚动','long-dialog-menu-minimum':'长弹窗底部菜单',
};
const order=['projects','settings','create-dialog','create-dialog-select','detail','projects-minimum','settings-minimum','detail-minimum'];
const shots=[...before.screenshots].sort((a,b)=>{
 const role=x=>x.file.replace(/-(light|dark)\.png$/,'');
 return (order.includes(role(a))?order.indexOf(role(a)):99)-(order.includes(role(b))?order.indexOf(role(b)):99)||a.file.localeCompare(b.file);
});
async function pngSize(file){const bytes=await fs.readFile(path.join(root,file));return {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};}
const comparisons=[];
for(const shot of shots){
 const matching=after.screenshots.find(x=>x.file===shot.file);
 if(!matching||JSON.stringify(matching.viewport)!==JSON.stringify(shot.viewport)||matching.target!==shot.target)throw new Error(`Unmatched capture: ${shot.file}`);
 const original=await pngSize(`before/${shot.file}`),revised=await pngSize(`after/${shot.file}`);
 if(shot.target==='page'&&[original,revised].some(s=>s.width!==shot.viewport.width||s.height!==shot.viewport.height))throw new Error(`Unexpected page dimensions: ${shot.file}`);
 comparisons.push({...shot,name:shot.file.replace(/-(light|dark)\.png$/,''),beforeSize:original,afterSize:revised});
}
// These historical native captures were supplied as JPEG. Keep their original bytes.
const nativeFiles=(await fs.readdir(path.join(root,'native'))).filter(x=>x.endsWith('.jpg'));
async function jpegSize(file){
 const bytes=await fs.readFile(path.join(root,file));
 if(bytes[0]!==0xff||bytes[1]!==0xd8)throw new Error(`Not JPEG: ${file}`);
 for(let offset=2;offset<bytes.length;){
  if(bytes[offset++]!==0xff)throw new Error(`Invalid JPEG marker: ${file}`);
  while(bytes[offset]===0xff)offset++;
  const marker=bytes[offset++],length=bytes.readUInt16BE(offset);
  if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))return {width:bytes.readUInt16BE(offset+5),height:bytes.readUInt16BE(offset+3)};
  offset+=length;
 }
 throw new Error(`Missing JPEG frame: ${file}`);
}
const native=await Promise.all(nativeFiles.map(async file=>({file,format:'JPEG',lossy:true,size:await jpegSize(`native/${file}`)})));
const sections=comparisons.map(shot=>`<section data-theme="${shot.theme}" data-size="${shot.viewport.width}" data-group="${order.includes(shot.name)?'main':'states'}"><h2>${names[shot.name]??shot.name}<span>${shot.theme==='light'?'浅色':'深色'} · ${shot.viewport.width}×${shot.viewport.height}${shot.target==='page'?'':' · 完整应用内区域裁切'}</span></h2><div class="pair">${['before','after'].map((stage,i)=>`<figure><figcaption>${i?'修改后':'修改前'}</figcaption><a href="${stage}/${shot.file}" target="_blank" rel="noopener"><img src="${stage}/${shot.file}" loading="lazy" alt="${names[shot.name]??shot.name} ${shot.theme} ${i?'修改后':'修改前'}"></a></figure>`).join('')}</div></section>`).join('\n');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mono UI · 2026-10-21 视觉校准对比</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fafafa;color:#252525;font:14px/1.6 'Segoe UI','Microsoft YaHei',sans-serif}main{max-width:1760px;padding:32px;margin:auto}h1{font-size:22px;margin:0 0 12px}p{color:#646464;margin:8px 0}a{color:inherit;text-underline-offset:3px}h2{font-size:15px;margin:0 0 12px}h2 span{margin-left:16px;font-size:13px;font-weight:400;color:#646464}.filters{display:flex;gap:20px;flex-wrap:wrap;align-items:center;padding:20px 0;border-bottom:1px solid #e5e5e5}label{display:flex;align-items:center;gap:8px}select{font:inherit;padding:6px 10px;border:1px solid #d6d6d6;border-radius:6px;background:white;color:inherit}.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}figure{margin:0;min-width:0}figcaption{margin-bottom:8px;font-size:13px;color:#646464}img{display:block;width:100%;height:auto;border:1px solid #e5e5e5;border-radius:6px}section{margin:32px 0 48px}section[hidden]{display:none}.native{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:24px}.meta{font-size:13px}#count{margin-left:auto;color:#646464}:focus-visible{outline:2px solid #737373;outline-offset:3px}@media(max-width:900px){main{padding:20px}.pair{grid-template-columns:1fr}h2 span{display:block;margin-left:0}.native{grid-template-columns:1fr}}</style>
<main><h1>Mono UI · 现有界面视觉校准</h1><p>左侧为修改前，右侧为修改后。共 ${comparisons.length} 组原图，均来自当前完整 Vite 应用，使用相同文案、示例数据、主题与视口。点击图片可查看原尺寸。</p><p>文字：名称与说明 14/22；比例：216px 侧栏、48px 顶栏、64px 双行列表；表面：保留必要边界与状态反馈，让菜单和弹窗承担浮层阴影。</p><p class="meta">实际 Chromium 字体：中文 Microsoft YaHei，英文与日期数字 Segoe UI Variable。<a href="fonts-before.json">修改前字体证据</a> · <a href="fonts-after.json">修改后字体证据</a> · <a href="verify.log">类型 / 构建 / 14 项单元测试</a> · <a href="e2e.log">42 项 E2E</a> · <a href="review.json">截图核对记录</a> · <a href="#native">Windows 原生截图</a></p>
<div class="filters"><label>主题<select id="theme"><option value="all">浅色与深色</option><option value="light">浅色</option><option value="dark">深色</option></select></label><label>视口<select id="size"><option value="all">全部尺寸</option><option value="1280">1280×880</option><option value="960">960×680</option></select></label><label>内容<select id="group"><option value="main">主要页面</option><option value="all">全部页面与状态</option><option value="states">控件与回归状态</option></select></label><span id="count" aria-live="polite"></span></div>
<div id="comparisons">${sections}</div><h2 id="native">Windows Tauri · 修改后真实窗口</h2><p>单独的原生会话，保留既存的 6 条记录；浏览器隔离会话为原有 7 条示例。原生图片包含系统窗口边框，为历史有损 JPEG；本次仅修正 .jpg 后缀、引用和 JPEG 尺寸读取，原始字节保持不变，未重编码或恢复字体细节。本轮未切换或专项验证 Windows 100% / 125% 系统 DPI，也未构建安装包。原生拖拽未改变窗口尺寸，960×680 的验证范围为完整浏览器应用。</p><div class="native">${native.map(x=>`<figure><figcaption>${x.file} · ${x.size.width}×${x.size.height}（窗口截图）</figcaption><a href="native/${x.file}" target="_blank" rel="noopener"><img src="native/${x.file}" alt="Windows ${x.file}" loading="lazy"></a></figure>`).join('')}</div><p>这是本轮可运行的视觉草案，尚未代表用户认可。</p></main>
<script>const filters=['theme','size','group'].map(x=>document.getElementById(x));function update(){let visible=0;document.querySelectorAll('#comparisons section').forEach(section=>{section.hidden=filters.some(select=>select.value!=='all'&&section.dataset[select.id]!==select.value);visible+=!section.hidden});document.getElementById('count').textContent=visible+' 组对比'}filters.forEach(select=>select.addEventListener('change',update));update();</script></html>`;
await fs.writeFile(path.join(root,'index.html'),html);
await fs.writeFile(path.join(root,'review.json'),JSON.stringify({generatedAt:new Date().toISOString(),beforeCapturedAt:before.capturedAt,afterCapturedAt:after.capturedAt,origin:after.origin,browser:after.browser,visualStatus:'draft',comparisons,native,consoleErrors:after.consoleErrors,pageErrors:after.pageErrors,unverified:['Windows 100%/125% system DPI switching','Native minimum window: drag did not resize the window','Native WebView2 platform fonts','NSIS installer and install/uninstall']},null,2)+'\n');
console.log(JSON.stringify({comparisonPairs:comparisons.length,nativeScreenshots:native.length,pageErrors:after.pageErrors,consoleErrors:after.consoleErrors},null,2));
