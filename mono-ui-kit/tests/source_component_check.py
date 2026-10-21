from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import json,re
import argparse
parser=argparse.ArgumentParser();parser.add_argument('--browser',default=None);args=parser.parse_args()
R=Path(__file__).resolve().parents[1]/'preview/current'
checks=[]; errors=[]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=args.browser,headless=True,args=['--no-sandbox'])
 ctx=b.new_context(viewport={'width':1280,'height':880},device_scale_factor=1)
 page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
 fixture=R.joinpath('source-fixture.html').read_text()
 storage="<script>const __store=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:k=>__store.get(k)??null,setItem:(k,v)=>__store.set(k,String(v)),removeItem:k=>__store.delete(k)}});</script>"
 page.set_content(fixture.replace('<div id="root">',storage+'<div id="root">'),wait_until='load');page.wait_for_timeout(350)
 print('title',page.title(),'body',page.locator('body').inner_text()[:100])
 expect(page.locator('tbody tr')).to_have_count(7)
 def shot(name):
  page.mouse.move(1,1);page.wait_for_timeout(180);page.screenshot(path=str(R/name),animations='disabled')
 def check(name,result=True):
  assert result,name;checks.append(name)
 shot('list-composition-light.png')
 page.get_by_role('button',name='切换深色模式').click();shot('list-composition-dark.png')
 check('seven actual ProjectList records rendered from source')
 page.get_by_role('searchbox').fill('文件');expect(page.locator('tbody tr')).to_have_count(1)
 page.get_by_role('button',name='清除搜索').click();expect(page.locator('tbody tr')).to_have_count(7);expect(page.get_by_role('searchbox')).to_be_focused();check('shared clear control resets search and restores input focus')
 page.get_by_role('button',name='Desktop Studio',exact=True).click();expect(page.locator('tbody tr[data-selected]')).to_have_count(1);check('ProjectList selected row has persistent feedback')
 page.get_by_role('navigation',name='主导航').get_by_role('button',name='设置',exact=True).click();shot('settings-dark.png')
 expect(page.get_by_role('button',name='保存更改',exact=True)).to_have_count(1);check('actual SettingsPage has one save action')
 expect(page.get_by_role('button',name='保存更改',exact=True)).to_be_disabled();page.get_by_label('工作区名称',exact=True).fill('Mono 工作空间');expect(page.get_by_role('button',name='保存更改',exact=True)).to_be_enabled();check('save enabled only for modified preferences')
 page.get_by_role('button',name='切换浅色模式').click();shot('settings-light.png')
 page.get_by_role('button',name='保存更改',exact=True).click();expect(page.get_by_role('button',name='保存更改',exact=True)).to_be_disabled();check('save callback updates the source settings view')
 page.get_by_role('navigation',name='主导航').get_by_role('button',name='现有控件',exact=True).click();shot('controls-light.png')
 width=page.get_by_test_id('loading-width').bounding_box()['width'];page.get_by_role('switch',name='切换加载').check();check('loading button preserves width',page.get_by_test_id('loading-width').bounding_box()['width']==width)
 page.get_by_role('textbox',name='名称',exact=True).click();shot('field-focus-light.png')
 dims=page.get_by_role('button',name='关闭预览').bounding_box();check('icon button square',dims['width']==dims['height'])
 bw=page.locator('.ui-badge').first.bounding_box()['width'];check('badge uses intrinsic content width',bw<100)
 styles=page.get_by_role('textbox',name='名称',exact=True).evaluate('(el)=>({border:getComputedStyle(el).borderColor,shadow:getComputedStyle(el).boxShadow})')
 check('actual focused field has an attached halo',styles['shadow']!='none')
 page.get_by_role('button',name='切换深色模式').click();page.get_by_role('textbox',name='错误名称',exact=True).click();shot('field-error-dark.png')
 for theme in ['light','dark']:
  page.evaluate('(t)=>document.documentElement.dataset.theme=t',theme)
  page.get_by_role('navigation',name='主导航').get_by_role('button',name=re.compile('^所有项目')).click()
  page.set_viewport_size({'width':960,'height':680});shot('list-minimum-'+theme+'.png')
  check('no document overflow at 960px '+theme,page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
  check('table content stays within width at 960px '+theme,page.locator('.ui-table-scroll').evaluate('e=>e.scrollWidth<=e.clientWidth+1'))
  page.set_viewport_size({'width':1280,'height':880})
 check('no browser runtime exceptions',not errors)
 b.close()
R.joinpath('source-component-checks.json').write_text(json.dumps({'scope':'actual core components + actual SettingsPage/ProjectList in isolated React fixture, not full Workbench','runtime':'React 19.1.1 retained from input archive; Chromium; set_content with an in-memory localStorage test double' ,'checks':checks,'count':len(checks),'errors':errors,'focusSample':styles,'notVerified':['real-origin persistence','npm ci','full TypeScript typecheck','Vite build','Radix Select/Dialog runtime and focus layers','Windows WebView2/exe']},ensure_ascii=False,indent=2))
print('PASS',len(checks))
