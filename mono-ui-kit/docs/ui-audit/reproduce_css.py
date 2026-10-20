from pathlib import Path
from playwright.sync_api import sync_playwright
import json
ROOT=Path('/mnt/data/mono-review-verified/mono-ui-kit')
OUT=Path('/mnt/data/mono-ui-audit')
css=(ROOT/'packages/core/src/tokens.css').read_text()+'\n'+(ROOT/'packages/core/src/styles.css').read_text().replace("@import './tokens.css';",'')
svg='<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16" stroke="currentColor"/></svg>'
html='''<!doctype html><html><meta charset="UTF-8"><style>'''+css+'''</style><body><div style="padding:40px;display:flex;align-items:start;gap:20px;flex-direction:column"><button id="p" class="ui-button" data-variant="primary" data-size="md">保存更改</button><button id="plain" class="ui-button" data-variant="secondary" data-size="md">继续</button><button id="icon" aria-label="关闭" class="ui-button" data-variant="ghost" data-size="md">'''+svg+'''</button><input id="input" class="ui-input" value="普通输入框"><input id="disabled" class="ui-input" value="禁用输入框" disabled></div></body></html>'''
(OUT/'original-css-repro.html').write_text(html)
style='''el => { const s = getComputedStyle(el), r=el.getBoundingClientRect(); return {background:s.backgroundColor,color:s.color,border:s.borderColor,outline:s.outline,outlineOffset:s.outlineOffset,opacity:s.opacity,width:r.width,height:r.height};}'''
report={'scope':'Isolated Chromium DOM/CSS reproduction using unmodified original tokens.css and styles.css; NOT a full React app, Tauri, or Windows test.','source':'mono-ui-kit-source-20261020.zip','results':{}}
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 page=browser.new_page(viewport={'width':1000,'height':680})
 page.set_content(html)
 for theme in ['light','dark']:
  page.evaluate('(theme)=>document.documentElement.dataset.theme=theme',theme)
  page.mouse.move(950,620)
  page.wait_for_timeout(180)
  default=page.locator('#p').evaluate(style)
  page.locator('#p').hover(); page.wait_for_timeout(180)
  hover=page.locator('#p').evaluate(style)
  page.locator('#input').click();page.wait_for_timeout(180)
  focused=page.locator('#input').evaluate(style)
  report['results'][theme]={'primary_default':default,'primary_hover':hover,'input_focused':focused,'input_disabled':page.locator('#disabled').evaluate(style)}
 page.evaluate('document.documentElement.dataset.theme="light"')
 report['results']['icon_button_dimensions']=page.locator('#icon').evaluate(style)
 before=page.locator('#plain').evaluate(style)
 page.locator('#plain').evaluate('el=>el.innerHTML=\'<span class="ui-spinner" aria-hidden="true"></span>继续\'')
 after=page.locator('#plain').evaluate(style)
 report['results']['loading_width']={'before':before['width'],'after':after['width'],'delta':after['width']-before['width']}
 browser.close()
(OUT/'css-observations.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
print(json.dumps(report,ensure_ascii=False,indent=2))
