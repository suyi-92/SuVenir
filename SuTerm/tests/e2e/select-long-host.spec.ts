import {expect,test} from '@playwright/test';
import {chooseApplicationAction,installSshMock,sshCalls} from './ssh-fixture';

for(const theme of ['light','dark'])for(const width of [920,1280])test(`the fixed UI package preserves long SFTP host labels in one-line selections / ${theme} / ${width}`,async({page})=>{
 const name='生产主机完整名称'.repeat(38)+'-LongUnbrokenHostIdentity'.repeat(8);
 const host={id:'long-select-host',name,address:'192.0.2.17',port:22,user:'tester',group:'测试',note:''};
 await page.setViewportSize({width,height:width===920?620:880});await installSshMock(page);await page.goto('/');
 await page.evaluate(({host,theme})=>{localStorage.setItem('suterm.hosts.v1',JSON.stringify([host]));localStorage.setItem('mono-theme',theme);},{host,theme});
 await page.reload();await chooseApplicationAction(page,'文件');
 const dialog=page.getByRole('complementary',{name:'文件',exact:true}),trigger=dialog.getByRole('combobox',{name:'文件主机',exact:true});
 await trigger.click();const option=page.getByRole('option',{name,exact:true});await expect(option).toHaveAccessibleName(name);expect(await option.textContent()).toBe(name);
 const candidate=await option.evaluate(element=>{
  const text=element.querySelector('.sk-select-item-text')!,range=document.createRange();range.selectNodeContents(text);
  return {wrap:getComputedStyle(text).whiteSpace,lines:new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size,overflow:element.scrollWidth-element.clientWidth};
 });
 expect(candidate.wrap).toBe('normal');expect(candidate.lines).toBeGreaterThan(1);expect(candidate.overflow).toBeLessThanOrEqual(1);
 await option.click();await expect(page.locator('.sk-select-content')).toHaveCount(0);await expect(trigger).toHaveText(name);expect(await trigger.textContent()).toBe(name);
 const layout=await trigger.evaluate(element=>{
  const value=element.querySelector('.sk-select-value')!,text=value.querySelector('.sk-select-item-text')!,chevron=element.querySelector('.sk-select-chevron')!;
  const range=document.createRange();range.selectNodeContents(text);const control=element.getBoundingClientRect(),ink=range.getBoundingClientRect(),box=value.getBoundingClientRect(),arrow=chevron.getBoundingClientRect();
  return {lines:new Set([...range.getClientRects()].map(rect=>Math.round(rect.top*10)/10)).size,ellipsis:getComputedStyle(value).textOverflow,clipped:value.scrollWidth>value.clientWidth,
   contained:ink.top>=control.top&&ink.bottom<=control.bottom,arrowVisible:arrow.left>=box.right-1&&arrow.right<=control.right,overflow:element.scrollWidth-element.clientWidth};
 });
 expect(layout).toMatchObject({lines:1,ellipsis:'ellipsis',clipped:true,contained:true,arrowVisible:true});expect(layout.overflow).toBeLessThanOrEqual(1);
 const bodyOverflow=await dialog.evaluate(element=>{const body=element.querySelector('.tool-sidebar-body')!;return body.scrollWidth-body.clientWidth;});
 await dialog.screenshot({path:`.local/select-sftp-resume/fixed-host-${theme}-${width}.png`,animations:'disabled'});
 expect(bodyOverflow).toBeLessThanOrEqual(1);
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);expect(await sshCalls(page,'ssh_connect')).toHaveLength(0);
 await trigger.focus();await page.keyboard.press('Space');await expect(option).toBeFocused();await page.keyboard.press('Escape');await expect(page.locator('.sk-select-content')).toHaveCount(0);await expect(trigger).toBeFocused();
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 const request=(await sshCalls(page,'tool_start')).at(-1)!.args.request;expect(request).toMatchObject({sftp:true,sftpTarget:{hostId:host.id,label:name}});
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('suterm.hosts.v1')!)[0].name)).toBe(name);
});

test('the overflowing SFTP host list scrolls and selects without arrow buttons', async ({page}) => {
 const hosts = Array.from({length: 64}, (_, index) => ({
  id: `scroll-host-${index}`, name: `文件主机 ${String(index).padStart(2, '0')}`, address: `192.0.2.${index + 1}`,
  port: 22, user: 'tester', group: '测试', note: '',
 }));
 await installSshMock(page);
 await page.addInitScript(value => localStorage.setItem('suterm.hosts.v1', JSON.stringify(value)), hosts);
 await page.goto('/');
 await chooseApplicationAction(page, '文件');
 const trigger = page.getByRole('combobox', {name: '文件主机', exact: true});
 await trigger.click();
 const menu = page.getByRole('listbox');
 const viewport = menu.locator('.sk-select-viewport');
 await expect(menu.locator('.sk-select-scroll')).toHaveCount(0);
 expect(await viewport.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
 await viewport.hover();
 await page.mouse.wheel(0, 320);
 await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
 await page.keyboard.press('End');
 await expect(menu.getByRole('option', {name: '文件主机 63', exact: true})).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(trigger).toHaveText('文件主机 63');
 await expect(trigger).toBeFocused();
 expect(await sshCalls(page, 'tool_start')).toHaveLength(0);
});
