import assert from 'node:assert/strict';

// Only called for current-source archives. Fixed 0.3.0 keeps the shared old suite.
export async function checkRound7Consumer(page, {stablePathBusyCapabilities = false} = {}) {
  const sample=page.getByTestId('package-round7');
  const input=sample.getByRole('textbox',{name:'包内资源路径',exact:true});
  const pathField=sample.locator('.ui-path-field');
  const fieldSize=()=>pathField.evaluate(element=>{const rect=element.getBoundingClientRect();return {width:rect.width,height:rect.height};});
  const clear=sample.getByRole('button',{name:'清除包内资源路径',exact:true});
  const browse=sample.getByRole('button',{name:'选择包内资源路径',exact:true});
  const form=sample.getByRole('form',{name:'包内路径表单',exact:true});
  const preview=sample.getByLabel('包内预览路径',{exact:true});
  const pathRequests=sample.getByLabel('包内路径请求',{exact:true});
  const sizeRequests=sample.getByLabel('包内分栏请求',{exact:true});
  const commits=sample.getByLabel('包内分栏完成',{exact:true});
  const separator=sample.getByRole('separator',{name:'包内资源设置',exact:true});
  const primary=sample.getByRole('region',{name:'包内资源设置',exact:true});
  const secondary=sample.getByRole('region',{name:'包内资源预览',exact:true});
  const draft=sample.getByRole('textbox',{name:'包内资源草稿',exact:true});
  const formData=()=>form.evaluate(element=>[...new FormData(element)]);
  const focused=async locator=>{await page.waitForFunction(element=>document.activeElement===element,await locator.elementHandle());};
  const historicalClear=['0.4.0','0.4.1'].includes(await page.getByLabel('安装版本',{exact:true}).innerText());
  const shownSize=async()=>Number(await separator.getAttribute('aria-valuenow'));
  const geometry=async()=>{
    const [left,right,bar]=await Promise.all([primary.boundingBox(),secondary.boundingBox(),separator.boundingBox()]);
    assert.ok(left&&right&&bar);assert.ok(left.width>0&&right.width>0&&bar.width>0);
    assert.ok(Math.abs(left.width/(left.width+right.width)*100-await shownSize())<0.2,'Rendered ratio excludes the separator width');
    assert.ok(Math.abs(left.x+left.width-bar.x)<1&&Math.abs(bar.x+bar.width-right.x)<1,'Panels and separator form physical left/right columns');
  };
  const reset=()=>sample.getByRole('button',{name:'重置包内路径双栏',exact:true}).click();
  await reset();
  assert.equal(await input.getAttribute('type'),'text');assert.equal(await input.getAttribute('name'),'path');
  assert.equal(await input.getAttribute('form'),'package-path-form');assert.equal(await input.getAttribute('required'),'');
  assert.ok(await input.getAttribute('aria-describedby'));
  assert.ok(await input.evaluate(element=>getComputedStyle(element).getPropertyValue('--ui-control').trim()));
  assert.equal(await input.evaluate(element=>getComputedStyle(element).borderTopStyle),'solid');
  assert.equal(await clear.getAttribute('type'),'button');assert.equal(await browse.getAttribute('type'),'button');
  assert.equal(await pathRequests.innerText(),'[]');assert.equal(await sizeRequests.innerText(),'[]');assert.equal(await commits.innerText(),'[]');
  const raw=String.raw` \\合成服务器\资源 目录\O'Brien "双引号"\连续EnglishPathWithoutBreak0123456789.txt `;
  await input.fill(raw);assert.equal(await input.inputValue(),raw);assert.equal(await preview.innerText(),raw.trim());
  // textContent preserves outer spaces that innerText normalizes.
  assert.equal(await preview.textContent(),raw);assert.deepEqual(await formData(),[['path',raw]]);
  await input.press('Home');assert.equal(await input.evaluate(element=>element.selectionStart),0);
  await input.press('End');assert.equal(await input.evaluate(element=>element.selectionStart),raw.length);
  await sample.getByRole('button',{name:'提交包内路径',exact:true}).click();
  assert.deepEqual(JSON.parse(await sample.getByLabel('包内路径表单结果',{exact:true}).innerText()),[['path',raw]]);
  const reject=sample.getByRole('checkbox',{name:'拒绝包内路径更新',exact:true});await reject.click();
  await input.fill('C:\\拒绝更新.txt');assert.equal(await input.inputValue(),raw);assert.deepEqual(await formData(),[['path',raw]]);
  await clear.click();assert.equal(await input.inputValue(),raw);assert.equal(JSON.parse(await pathRequests.innerText()).at(-1),'');await focused(input);
  await browse.click();assert.equal(await input.inputValue(),raw);assert.equal(await sample.getByLabel('包内选择次数',{exact:true}).innerText(),'1');assert.deepEqual(await formData(),[['path',raw]]);
  await reject.click();await clear.click();assert.equal(await input.inputValue(),'');await focused(input);
  if(historicalClear)assert.equal(await clear.isDisabled(),true);
  else assert.equal(await clear.count(),0,'Empty paths hide the clear action in the current release');
  assert.deepEqual(await formData(),[['path','']]);
  const beforeRequired=await sample.getByLabel('包内路径提交次数',{exact:true}).innerText();
  await form.evaluate(element=>element.requestSubmit());assert.equal(await sample.getByLabel('包内路径提交次数',{exact:true}).innerText(),beforeRequired);await focused(input);
  await browse.click();const selected=String.raw`\\合成服务器\共享 目录\模拟选择.txt`;
  assert.equal(await input.inputValue(),selected);assert.deepEqual(await formData(),[['path',selected]]);
  assert.equal(await sample.getByLabel('包内路径提交次数',{exact:true}).innerText(),beforeRequired,'Auxiliary buttons never submit');
  for(const label of ['包内路径忙碌','包内路径只读']){
    const beforeBusy=stablePathBusyCapabilities&&label==='包内路径忙碌'?await fieldSize():null;
    const flag=sample.getByRole('checkbox',{name:label,exact:true});await flag.click();
    assert.equal(await input.isDisabled(),false);assert.equal(await input.getAttribute('readonly'),'');
    assert.equal(await clear.isDisabled(),true);assert.equal(await browse.isDisabled(),true);assert.deepEqual(await formData(),[['path',selected]]);
    if(beforeBusy){
      const status=sample.locator('.ui-path-field [role="status"]');assert.equal(await status.textContent(),'正在选择包内资源路径…');
      assert.equal(await status.evaluate(element=>getComputedStyle(element).position),'absolute');
      assert.ok((await input.getAttribute('aria-describedby')).split(' ').includes(await status.getAttribute('id')));
      assert.deepEqual(await fieldSize(),beforeBusy,'busy feedback must not enlarge the field');
    }
    await flag.click();assert.equal(await input.getAttribute('readonly'),null);
    if(beforeBusy)assert.deepEqual(await fieldSize(),beforeBusy,'completion must preserve the original field size');
  }
  const disabled=sample.getByRole('checkbox',{name:'包内路径禁用',exact:true});await disabled.click();
  assert.equal(await input.isDisabled(),true);assert.equal(await clear.isDisabled(),true);assert.equal(await browse.isDisabled(),true);assert.deepEqual(await formData(),[]);await disabled.click();

  assert.equal(await separator.getAttribute('aria-orientation'),'vertical');
  assert.equal(await separator.getAttribute('aria-valuemin'),'20');assert.equal(await separator.getAttribute('aria-valuemax'),'80');
  assert.equal(await separator.getAttribute('aria-controls'),await primary.getAttribute('id'));
  assert.equal(await separator.evaluate(element=>getComputedStyle(element.parentElement).display),'grid');await geometry();
  assert.equal(await sample.getByRole('separator',{name:'包内非受控主栏',exact:true}).getAttribute('aria-valuenow'),'35');
  await draft.fill('包内局部草稿在调整期间保持');const mountedDraft=await draft.elementHandle(),mountedInput=await input.elementHandle();
  await separator.focus();await page.keyboard.down('ArrowRight');assert.equal(await shownSize(),51);assert.equal(await commits.innerText(),'[]');
  await page.keyboard.up('ArrowRight');assert.deepEqual(JSON.parse(await commits.innerText()),[51]);await geometry();
  await sample.getByRole('checkbox',{name:'拒绝包内分栏更新',exact:true}).click();await separator.press('ArrowRight');
  assert.equal(await shownSize(),51);assert.equal(JSON.parse(await sizeRequests.innerText()).at(-1),52);assert.deepEqual(JSON.parse(await commits.innerText()),[51]);
  await sample.getByRole('checkbox',{name:'拒绝包内分栏更新',exact:true}).click();
  await sample.getByRole('button',{name:'外部重置包内比例',exact:true}).click();assert.equal(await shownSize(),40);assert.deepEqual(JSON.parse(await commits.innerText()),[51]);
  await separator.press('Home');assert.equal(await shownSize(),20);await separator.press('End');assert.equal(await shownSize(),80);
  await reset();await draft.fill('调整后草稿仍在');
  const bar=await separator.boundingBox();assert.ok(bar);await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);await page.mouse.down();
  await page.mouse.move(bar.x+bar.width/2+70,bar.y+bar.height/2,{steps:5});const dragged=await shownSize();assert.ok(dragged>50);assert.equal(await commits.innerText(),'[]');
  await page.mouse.up();assert.deepEqual(JSON.parse(await commits.innerText()),[dragged]);await geometry();
  const nextBar=await separator.boundingBox();assert.ok(nextBar);await page.mouse.move(nextBar.x+nextBar.width/2,nextBar.y+nextBar.height/2);await page.mouse.down();
  await page.mouse.move(nextBar.x+nextBar.width/2-35,nextBar.y+nextBar.height/2,{steps:3});const beforeCancel=await shownSize();await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await shownSize(),beforeCancel);assert.deepEqual(JSON.parse(await commits.innerText()),[dragged]);
  const requestsBeforeNarrow=await sizeRequests.innerText();await sample.getByRole('checkbox',{name:'包内窄容器',exact:true}).click();
  await geometry();assert.equal(await shownSize(),beforeCancel);assert.equal(await sizeRequests.innerText(),requestsBeforeNarrow);
  assert.equal(await mountedDraft.evaluate(element=>element.isConnected),true);assert.equal(await mountedInput.evaluate(element=>element.isConnected),true);
  assert.equal(await draft.inputValue(),'调整后草稿仍在');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
  assert.notEqual(await page.locator('body').evaluate(element=>getComputedStyle(element).pointerEvents),'none');
  await reset();
  return {checks:'PathField/ResizablePanels/Props public tgz imports and CSS, literal paths/external form/FormData/required, controlled path rejection/clear focus/browse requests/busy/readOnly/disabled, shared accepted preview state, percent geometry excluding separator, controlled and default sizes/keyboard/one accepted commit/rejection/external reset/Home-End, real pointer drag/Escape cancellation/narrow width/persistent content slots and draft'};
}
