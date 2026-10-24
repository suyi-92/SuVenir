import {test,expect,type Locator,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

type ShadowNode={nodeId:number;nodeType:number;nodeValue:string;backendNodeId:number;children?:ShadowNode[];shadowRoots?:ShadowNode[]};
function textNode(node:ShadowNode,value:string):ShadowNode|undefined{
 if(node.nodeType===3&&node.nodeValue===value)return node;
 for(const child of [...node.children??[],...node.shadowRoots??[]]){const match=textNode(child,value);if(match)return match;}
}
// Measure the real native editor rather than recreating it with a styled span.
async function nativeTextBox(page:Page,input:Locator){
 const session=await page.context().newCDPSession(page);
 try{
  const {root}=await session.send('DOM.getDocument');
  const selector=await input.evaluate(element=>'#'+CSS.escape(element.id));
  const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});
  const {node}=await session.send('DOM.describeNode',{nodeId,depth:6,pierce:true});
  const text=textNode(node as ShadowNode,await input.inputValue());expect(text).toBeDefined();
  const {quads}=await session.send('DOM.getContentQuads',{backendNodeId:text!.backendNodeId});
  const quad=quads[0] as number[];return {top:quad[1]!,bottom:quad[5]!};
 }finally{await session.detach();}
}
async function inkBox(page:Page,control:Locator,theme:'light'|'dark',scale:number){
 const png=await control.screenshot({caret:'hide',animations:'disabled'});
 return page.evaluate(async({base64,theme,scale})=>{
  const image=new Image();image.src=`data:image/png;base64,${base64}`;await image.decode();
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0);const {data}=ctx.getImageData(0,0,image.width,image.height);
  let top=image.height,bottom=-1;
  // Exclude the border and trailing controls. Each sample fits in this text area.
  for(let y=3;y<image.height-3;y++)for(let x=Math.ceil(10*scale);x<Math.min(image.width-Math.ceil(30*scale),Math.ceil(145*scale));x++){
   const index=(y*image.width+x)*4,r=data[index]!,g=data[index+1]!,b=data[index+2]!;
   if(theme==='light'?Math.max(r,g,b)<110:Math.min(r,g,b)>160){top=Math.min(top,y);bottom=Math.max(bottom,y);}
  }
  return {top,bottom};
 },{base64:png.toString('base64'),theme,scale});
}

type PlatformFont={familyName:string;glyphCount:number};
async function platformFonts(page:Page,id:string,nativeValue?:string):Promise<PlatformFont[]>{
 const session=await page.context().newCDPSession(page);
 try{
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  const {root}=await session.send('DOM.getDocument',{depth:-1,pierce:true});
  const selector=await page.evaluate(id=>'#'+CSS.escape(id),id);
  const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});
  let fontNodeId=nodeId;
  if(nativeValue!==undefined){
   const {node}=await session.send('DOM.describeNode',{nodeId,depth:6,pierce:true});
   const editor=(node.shadowRoots as ShadowNode[]).flatMap(root=>root.children??[]).find(node=>node.children?.some(child=>child.nodeValue===nativeValue));
   expect(editor,'the actual native text editor exists').toBeDefined();fontNodeId=editor!.nodeId;
  }
  const {fonts}=await session.send('CSS.getPlatformFontsForNode',{nodeId:fontNodeId});
  return fonts as PlatformFont[];
 }finally{await session.detach();}
}

test('installed Noto SC is reached by the default native CJK fallback without splitting the word',async({browser})=>{
 const context=await browser.newContext({viewport:{width:1280,height:880},deviceScaleFactor:1.5,reducedMotion:'reduce'});
 try{
  const page=await context.newPage();await page.addInitScript(()=>localStorage.setItem('mono-theme','light'));await page.goto(fixture('case=field-typography'));
  const input=page.getByRole('textbox',{name:'对齐文本',exact:true});await input.fill('继续');await input.blur();
  const isNoto=(font:PlatformFont)=>/^Noto Sans (?:CJK )?SC(?:$| )/.test(font.familyName);
  const probe=await platformFonts(page,'noto-font-probe'),actual=await platformFonts(page,await input.getAttribute('id')??'','继续');
  expect(probe.reduce((count,font)=>count+font.glyphCount,0),'the independent font probe was actually laid out').toBe(2);
  const rendered=actual.filter(font=>font.glyphCount>0);
  expect(new Set(rendered.map(font=>font.familyName)).size,'both characters use one actual face').toBe(1);
  expect(rendered.reduce((count,font)=>count+font.glyphCount,0)).toBe(2);
  if(probe.some(isNoto)){
   expect(rendered.every(isNoto),'an installed Noto face is reached through the default font stack').toBe(true);
   await input.fill('继');await input.blur();const first=await inkBox(page,input,'light',1.5);
   await input.fill('续');await input.blur();const second=await inkBox(page,input,'light',1.5);
   expect(Math.abs(first.top-second.top),'Noto character upper ink edges at desktop scale').toBeLessThanOrEqual(1);
   expect(Math.abs(first.bottom-second.bottom),'Noto character lower ink edges at desktop scale').toBeLessThanOrEqual(1);
  }
  // Without Noto the actual fallback is still checked above; other typefaces
  // retain their own glyph outlines rather than forcing per-character offsets.
 }finally{await context.close();}
});

for(const theme of ['light','dark'] as const)for(const scale of [1,1.25,1.5]){
 test(`native input and Select share text baselines and visible ink / ${theme} / ${scale}`,async({browser})=>{
  const context=await browser.newContext({viewport:{width:1280,height:880},deviceScaleFactor:scale,reducedMotion:'reduce'});
  try{
   const page=await context.newPage();await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('case=field-typography'));
   const input=page.getByRole('textbox',{name:'对齐文本',exact:true}),select=page.getByRole('combobox',{name:'对齐选择',exact:true});
   for(const compact of [false,true]){
    await page.getByRole('checkbox',{name:'紧凑字段',exact:true}).setChecked(compact);
    for(const label of ['主要操作','AgjpQy Save','继续 AgjpQy']){
     await select.click();await page.getByRole('option',{name:label,exact:true}).click();await expect(input).toHaveValue(label);
     const native=await nativeTextBox(page,input),choice=await select.locator('.ui-select-value').evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);const box=range.getBoundingClientRect();return {top:box.top,bottom:box.bottom};});
     expect(Math.abs(native.top-choice.top),'native and Select text line top').toBeLessThan(.1);
     expect(Math.abs(native.bottom-choice.bottom),'native and Select text line bottom').toBeLessThan(.1);
     const inputTop=(await input.boundingBox())!.y;
     for(const field of [page.getByRole('combobox',{name:'对齐搜索选择',exact:true}),page.getByRole('textbox',{name:'对齐路径',exact:true})]){
      const other=await nativeTextBox(page,field),fieldTop=(await field.boundingBox())!.y;
      expect(Math.abs((native.top-inputTop)-(other.top-fieldTop)),'shared single-line editor baseline').toBeLessThan(.1);
     }
     const a=await inkBox(page,input,theme,scale),b=await inkBox(page,select,theme,scale);
     expect(a.bottom).toBeGreaterThan(a.top);expect(b.bottom).toBeGreaterThan(b.top);
     expect(Math.abs(a.top-b.top),'visible upper strokes').toBeLessThanOrEqual(1);
     expect(Math.abs(a.bottom-b.bottom),'visible lower strokes').toBeLessThanOrEqual(1);
    }
   }
   await input.fill('可编辑 AgjpQy');await input.press('ControlOrMeta+A');await input.press('ArrowLeft');await input.press('Delete');await expect(input).toHaveValue('编辑 AgjpQy');
   await input.fill('');await expect(input).toHaveAttribute('placeholder','字段占位文字');
   await expect(page.getByRole('textbox',{name:'多行排版',exact:true})).toHaveCSS('line-height','22px');
   await expect(page.getByRole('combobox',{name:'对齐搜索选择',exact:true})).toHaveValue('继续 AgjpQy');
   await expect(page.getByRole('textbox',{name:'对齐路径',exact:true})).toHaveValue('继续 AgjpQy');
   await expect(page.getByRole('spinbutton',{name:'对齐数值',exact:true})).toHaveValue('42');
  }finally{await context.close();}
 });
}
