from pathlib import Path
import json,re,argparse
from playwright.sync_api import sync_playwright, expect
parser=argparse.ArgumentParser();parser.add_argument('--browser',default=None);args=parser.parse_args()
R=Path(__file__).resolve().parents[1]; HTML=(R/'preview/index.html').read_text(); results=[]
fixture='''<script>const __store=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:k=>__store.has(k)?__store.get(k):null,setItem:(k,v)=>__store.set(k,String(v)),removeItem:k=>__store.delete(k),clear:()=>__store.clear()}});</script>'''
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=args.browser,headless=True,args=['--no-sandbox'])
 page=b.new_page(viewport={'width':1440,'height':960},device_scale_factor=1); errors=[]
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.set_content(HTML.replace('<div id="root">',fixture+'<div id="root">'),wait_until='load');page.wait_for_timeout(200)
 def passed(x): results.append(x);print('PASS',x)
 def shot(name):
  size=page.viewport_size;page.mouse.move(size['width']-1,size['height']-1);page.wait_for_timeout(230);page.screenshot(path=str(R/'preview'/name),full_page=True,animations='disabled')
 def nav(x):page.get_by_role('navigation',name='主导航').get_by_role('button',name=re.compile('^'+re.escape(x))).click()
 expect(page.locator('tbody tr')).to_have_count(7); passed('initial table: seven sample records')
 page.get_by_role('searchbox',name='搜索项目').fill('文件');expect(page.locator('tbody tr')).to_have_count(1);passed('search filters records')
 page.get_by_role('searchbox').fill('not-found');expect(page.get_by_text('没有找到匹配项目',exact=True)).to_be_visible();passed('empty result state')
 page.get_by_role('searchbox').fill('');page.get_by_role('combobox',name='项目类型',exact=True).select_option('效率工具');expect(page.locator('tbody tr')).to_have_count(2);passed('type filter')
 page.get_by_role('combobox',name='项目类型',exact=True).select_option('all');page.get_by_role('button',name=re.compile('^草稿')).click();expect(page.locator('tbody tr')).to_have_count(2);passed('status filter')
 page.get_by_role('button',name=re.compile('^全部项目')).click();
 shot('projects-light.png')
 page.get_by_role('button',name='切换深色模式').click();expect(page.locator('html')).to_have_attribute('data-theme','dark');shot('projects-dark.png');passed('dark mode, same screen structure')
 page.get_by_role('button',name='Desktop Studio',exact=True).click();expect(page.get_by_text('项目详情',exact=True)).to_be_visible();shot('detail-dark.png');page.get_by_role('button',name='关闭详情').click();passed('detail open and close')
 page.get_by_role('button',name='切换浅色模式').click();
 create=page.get_by_role('button',name='新建项目',exact=True);create.click();dialog=page.get_by_role('dialog');expect(dialog).to_be_visible();
 dialog.get_by_role('button',name='新建项目',exact=True).click();expect(dialog.get_by_text('请输入项目名称。')).to_be_visible();passed('create: required input validation')
 dialog.get_by_label('项目名称',exact=True).fill('Desktop Studio');dialog.get_by_role('button',name='新建项目',exact=True).click();expect(dialog.get_by_text('已有同名项目，请使用另一个名称。')).to_be_visible();passed('create: duplicate name validation')
 dialog.get_by_label('项目名称',exact=True).fill('我的桌面工具');dialog.get_by_label('描述（可选）').fill('使用同一套组件搭建。');shot('create-dialog.png')
 # Focus must stay within the native dialog.
 for _ in range(12):page.keyboard.press('Tab');assert page.evaluate('document.querySelector("dialog[open]").contains(document.activeElement)')
 passed('native dialog traps Tab focus')
 dialog.get_by_role('button',name='新建项目',exact=True).click();expect(dialog).not_to_be_visible();expect(page.locator('tbody tr')).to_have_count(8);passed('create record and update all counts')
 page.get_by_role('button',name='我的桌面工具',exact=True).click();page.get_by_role('button',name='删除项目',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='取消',exact=True).click();expect(page.get_by_role('button',name='我的桌面工具',exact=True)).to_be_visible();passed('delete cancellation retains data')
 page.get_by_role('button',name='删除项目',exact=True).click();page.get_by_role('dialog').get_by_role('button',name='确认删除',exact=True).click();expect(page.locator('tbody tr')).to_have_count(7);passed('confirmed deletion removes only sample record')
 nav('设置');page.get_by_label('工作区名称').fill('我的产品工作区');page.get_by_role('switch',name='紧凑列表').check();page.get_by_role('switch',name='显示 UI 版本').uncheck();page.get_by_role('button',name='保存更改',exact=True).first.click();expect(page.locator('html')).to_have_attribute('data-density','compact');expect(page.get_by_text('我的产品工作区',exact=True)).to_be_visible();shot('settings-light.png');passed('settings apply globally and update workspace label')
 nav('所有项目');expect(page.get_by_role('columnheader',name='UI 版本',exact=True)).to_have_count(0);passed('version-column preference is effective')
 nav('组件实验室');page.get_by_label('文字',exact=True).fill('开始导入');expect(page.get_by_role('button',name='开始导入',exact=True)).to_have_count(2);page.get_by_role('switch',name='禁用按钮').check();expect(page.get_by_role('button',name='开始导入',exact=True).first).to_be_disabled();page.get_by_role('switch',name='禁用按钮').uncheck();shot('components-light.png');passed('interactive component prop playground')
 page.get_by_role('button',name='预览操作弹窗').click();expect(page.get_by_role('dialog')).to_be_visible();page.keyboard.press('Escape');expect(page.get_by_role('dialog')).not_to_be_visible();passed('Escape closes the shared dialog')
 nav('界面模板');page.get_by_role('button',name='查看模板',exact=True).nth(1).click();expect(page.get_by_role('heading',name='设置',exact=True)).to_be_visible();passed('template navigation opens real page')
 page.get_by_role('button',name='黑夜',exact=True).click();shot('settings-dark.png')
 nav('版本与交接');expect(page.get_by_role('heading',name='版本与交接',exact=True)).to_be_visible();passed('version handoff screen')
 nav('所有项目');page.set_viewport_size({'width':960,'height':720});shot('projects-960.png')
 assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');passed('960px viewport has no document-level horizontal overflow')
 unlabeled=page.locator('button').evaluate_all("els=>els.filter(x=>!x.textContent.trim()&&!x.getAttribute('aria-label')).length")
 assert unlabeled==0;passed('all visible and hidden authored buttons have accessible labels')
 assert not errors,errors;passed('no uncaught browser runtime errors')
 b.close()
(R/'preview/browser-validation.json').write_text(json.dumps({'runtime':'React 19.1.1 / installed Chromium','delivery':'same source, TypeScript transpile, offline runtime','environment':'about:blank set_content; in-memory localStorage test double because container browser navigation is restricted','checks':results,'count':len(results),'consoleErrors':errors,'notVerified':['npm dependency install','full tsc typecheck','Vite production build','native Windows WebView2','Windows installer','real-origin localStorage durability']},indent=2,ensure_ascii=False))
