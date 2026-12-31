import {box, button, choose, expect, open, test, type Page} from './support';
import {openCloseFixture} from './window';

const presets = ['paper', 'pure', 'silk', 'botanical', 'glass'];

async function contrast(page: Page, selector: string, part: 'text' | 'border' | 'fill' | 'placeholder' = 'text') {
  return page.evaluate(({selector, part}) => {
    const channels = (value: string) => {
      const values = value.match(/[\d.]+/g)!.map(Number);
      return value.startsWith('color(srgb') ? values.map((c, i) => i < 3 ? c * 255 : c) : values;
    };
    const parseOpacity = (raw: string | undefined) => {
      const n = Number(raw ?? '1');
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
    };
    const toPremul = (rgba: number[], extraOpacity = 1) => {
      const a = Math.max(0, Math.min(1, (rgba[3] ?? 1) * extraOpacity));
      return [rgba[0] * a, rgba[1] * a, rgba[2] * a, a];
    };
    const over = (top: number[], bottom: number[]) => {
      const inv = 1 - top[3];
      return [top[0] + bottom[0] * inv, top[1] + bottom[1] * inv, top[2] + bottom[2] * inv, top[3] + bottom[3] * inv];
    };
    const scaleBuf = (buf: number[], g: number) => [buf[0] * g, buf[1] * g, buf[2] * g, buf[3] * g];
    const isModalPanel = (node: Element, st: CSSStyleDeclaration) =>
      node.matches('.sk-dialog-content') || (st.position === 'fixed' && node.matches('[role=dialog],[role=alertdialog]'));
    function splitCssList(raw: string | undefined): string[] {
      if (!raw) return [];
      const items: string[] = [];
      let depth = 0, start = 0, quote = '';
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === '\\') {
          i++;
          continue;
        }
        if (quote) {
          if (ch === quote) quote = '';
          continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')' && depth > 0) depth--;
        else if (ch === ',' && depth === 0) {
          items.push(raw.slice(start, i).trim());
          start = i + 1;
        }
      }
      const tail = raw.slice(start).trim();
      if (tail) items.push(tail);
      return items;
    }
    function overlayVisible(overlay: Element, targetAncestors: Set<Element>): boolean {
      const ovStyle = getComputedStyle(overlay);
      if (ovStyle.visibility === 'hidden' || ovStyle.visibility === 'collapse') return false;
      let checkedModalScope = false;
      for (let cur: Element | null = overlay; cur; cur = cur.parentElement) {
        const st = cur === overlay ? ovStyle : getComputedStyle(cur);
        if (st.display === 'none' || parseOpacity(st.opacity) <= 0) return false;
        if (!checkedModalScope && cur !== overlay && isModalPanel(cur, st)) {
          checkedModalScope = true;
          if (!targetAncestors.has(cur)) return false;
        }
      }
      return toPremul(channels(ovStyle.backgroundColor))[3] > 0;
    }
    function render(el: Element, leafPaint: number[] | null, skipTargetBg: boolean): number[] {
      const ancestors: Element[] = [];
      let nearestModal: Element | null = null;
      for (let cur: Element | null = el; cur; cur = cur.parentElement) {
        ancestors.push(cur);
        if (!nearestModal && isModalPanel(cur, getComputedStyle(cur))) nearestModal = cur;
      }
      const root = ancestors[ancestors.length - 1];
      const targetAncestors = new Set<Element>(ancestors);
      const included = new Set<Element>(ancestors);
      if (nearestModal) {
        for (const overlay of document.querySelectorAll('.sk-dialog-overlay:not([data-state="closed"])')) {
          if (!(overlay.compareDocumentPosition(nearestModal) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          if (!overlayVisible(overlay, targetAncestors)) continue;
          for (let cur: Element | null = overlay; cur; cur = cur.parentElement) included.add(cur);
        }
      }
      const childrenMap = new Map<Element, Element[]>();
      for (const node of included) {
        const p = node.parentElement;
        if (!p || !included.has(p)) continue;
        const list = childrenMap.get(p) ?? [];
        list.push(node);
        childrenMap.set(p, list);
      }
      for (const list of childrenMap.values()) {
        list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
      }
      function renderNode(node: Element): number[] {
        const st = getComputedStyle(node);
        const hiddenSelf = st.visibility === 'hidden' || st.visibility === 'collapse';
        const isTarget = node === el;
        let buf = hiddenSelf || (isTarget && skipTargetBg) ? [0, 0, 0, 0] : toPremul(channels(st.backgroundColor));
        for (const child of childrenMap.get(node) ?? []) {
          buf = over(renderNode(child), buf);
        }
        if (isTarget && leafPaint) buf = over(leafPaint, buf);
        return scaleBuf(buf, parseOpacity(st.opacity));
      }
      return over(renderNode(root), [255, 255, 255, 1]).slice(0, 3);
    }
    function luminance(rgb: number[]) {
      return rgb.reduce((sum, channel, i) => {
        const value = channel / 255;
        const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        return sum + linear * [0.2126, 0.7152, 0.0722][i];
      }, 0);
    }
    const elements = Array.from(document.querySelectorAll(selector));
    if (!elements.length) throw new Error(selector);
    return Math.min(...elements.map(el => {
      const style = getComputedStyle(el, part === 'placeholder' ? '::placeholder' : null);
      if (part === 'border' && parseFloat(style.borderLeftWidth) === 0) return 0;
      const leafHidden = style.visibility === 'hidden' || style.visibility === 'collapse';
      const leaf = part === 'fill' || leafHidden
        ? null
        : part === 'border'
          ? toPremul(channels(style.borderLeftColor))
          : toPremul(channels(style.color), part === 'placeholder' ? parseOpacity(style.opacity) : 1);
      const layerCount = Math.max(1, splitCssList(style.backgroundImage).length);
      const clips = splitCssList(style.backgroundClip || 'border-box');
      const finalClip = clips.length ? clips[(layerCount - 1) % clips.length] : 'border-box';
      const fgSkipBg = part === 'border' ? finalClip !== 'border-box' : false;
      const bgSkipBg = part === 'border' || part === 'fill';
      const fg = render(el, leaf, fgSkipBg);
      const bg = render(el, null, bgSkipBg);
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }));
  }, {selector, part});
}

test('五种主题与三种亮度切换不改变工作区几何尺寸', async ({page}) => {
  await open(page, 'installed');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-sukit-theme', 'paper');
  await expect(root).toHaveAttribute('data-sukit-mode', 'light');
  const geometry = () => page.locator('.app-header,.header-content,.overview,.adapter-picker,.profiles,.profile-columns,.profile-row,.observation,.operation-footer,.operation-bar,.suwifi button,.row-order b,.row-grip').evaluateAll(
    items => items.map(item => {
      const {x, y, width, height} = item.getBoundingClientRect();
      return [x, y, width, height];
    }));
  const initial = await geometry();
  await button(page, '主题').click();
  for (const preset of presets) {
    await page.getByTestId('sukit-theme-preset-' + preset).click();
    await expect(root).toHaveAttribute('data-sukit-theme', preset);
    for (const label of ['深色', '浅色', '跟随系统']) {
      await page.getByText(label, {exact: true}).click();
      await expect(root).toHaveAttribute('data-sukit-mode', label === '深色' ? 'dark' : 'light');
      expect(await geometry(), preset + label).toEqual(initial);
      const chrome = await page.locator('.app-header').evaluate(header => {
        const reference = document.createElement('span');
        reference.style.cssText = 'position:absolute;background:var(--sk-chrome-bg);border-bottom:1px solid var(--sk-border)';
        header.append(reference);
        const colors = (el: Element) => {
          const style = getComputedStyle(el);
          return [style.backgroundColor, style.borderBottom];
        };
        const result = {actual: colors(header), expected: colors(reference)};
        reference.remove();
        return result;
      });
      expect(chrome.actual, preset + label).toEqual(chrome.expected);
      for (const selector of ['.row-order b', '.profile-name [data-tone="positive"]', '.service-status-pill strong',
        '.profile-row[data-locked=true] .auth-copy', '.parameters dt', '.service-summary-text', '.probe-result span',
        '.profile-connect', '.operation-bar > span', '.theme-menu [aria-checked=true] .sk-theme-card-desc']) {
        expect(await contrast(page, selector), preset + label + selector).toBeGreaterThanOrEqual(4.5);
      }
      for (const selector of ['[role=checkbox][aria-checked=false]', '.adapter-picker [role=combobox]']) {
        expect(await contrast(page, selector, 'border'), preset + label + selector).toBeGreaterThanOrEqual(3);
      }
      expect(await contrast(page, '.row-grip svg'), preset + label + ' 手柄').toBeGreaterThanOrEqual(3);
    }
  }
  await page.reload();
  await expect(box(page, 'Office-5G-Lab')).toBeVisible();
  await expect(root).toHaveAttribute('data-sukit-theme', 'glass');
  await page.emulateMedia({colorScheme: 'dark'});
  await expect(root).toHaveAttribute('data-sukit-mode', 'dark');
  expect(await geometry()).toEqual(initial);
});

for (const preset of presets) {
  test(preset + ' 深浅配色下锁定活动行、名额、开关、表单与事务高亮可辨', async ({page}) => {
    await page.addInitScript(theme => localStorage.setItem('suwifi-theme-v2', JSON.stringify(theme)),
      {preset, mode: 'system'});
    for (const mode of ['light', 'dark'] as const) {
      await page.emulateMedia({colorScheme: mode, reducedMotion: 'reduce'});
      await open(page, 'missing');
      await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', mode);
      await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', preset);
      expect(await contrast(page, '.reserved'), mode + ' 保留名额').toBeGreaterThanOrEqual(4.5);
      await open(page, 'setup-error');
      const surface = await page.locator('.profiles').evaluate(el => getComputedStyle(el).backgroundColor);
      const readable = async (selector: string) => {
        expect(await contrast(page, selector), mode + ' ' + selector).toBeGreaterThanOrEqual(4.5);
      };
      await readable('.profile-connect');
      for (const checked of [false, true]) {
        const selector = '.profile-row[data-checked="' + checked + '"][data-locked="false"]';
        const row = page.locator(selector).filter({has: page.locator('.profile-connect')}).first();
        const connect = row.locator('.profile-connect');
        await expect(connect).toHaveAttribute('data-variant', 'secondary');
        await expect(connect).toHaveCSS('border-top-style', 'solid');
        await row.locator('.auth-copy').hover();
        await readable(selector + ':hover .profile-connect');
        await connect.hover();
        await readable(selector + ' .profile-connect:hover');
        await page.mouse.down();
        await readable(selector + ' .profile-connect:active');
        await row.locator('.auth-copy').hover();
        await page.mouse.up();
        await row.focus();
        await readable(selector + '[data-active=true] .profile-connect');
      }
      await page.locator('.profile-row[data-locked=true]').first().click();
      expect(await contrast(page, '[data-active=true][data-locked=true] .auth-copy'), mode + ' 锁定行').toBeGreaterThanOrEqual(4.5);
      for (const checked of [false, true]) {
        const toggle = page.getByRole('switch');
        if (checked) await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', String(checked));
        for (const selector of ['[role=switch]', '[role=switch] > span']) {
          await expect.poll(() => contrast(page, selector, 'fill'), {message: mode + selector}).toBeGreaterThanOrEqual(3);
        }
      }
      await button(page, '高级参数').click();
      await expect(page.locator('.advanced-dialog')).toHaveCSS('background-color', surface);
      await expect(page.locator('.advanced-dialog')).toHaveCSS('opacity', '1');
      await expect(page.locator('.sk-dialog-overlay').last()).toHaveCSS('opacity', '1');
      await choose(page, '探测模式', /Custom/);
      expect(await contrast(page, '.target-fields input[placeholder="example.com"]', 'placeholder'),
        mode + ' 占位文字').toBeGreaterThanOrEqual(4.5);
      expect(await contrast(page, '.target-fields [aria-checked=false]'), mode + ' 分段标签').toBeGreaterThanOrEqual(4.5);
      const fields = await page.locator('.target-fields').evaluate(group => {
        const fill = (selector: string) => getComputedStyle(group.querySelector(selector)!.parentElement!).backgroundColor;
        return [fill('input:disabled'), fill('input[placeholder="example.com"]')];
      });
      expect(fields[0]).not.toBe(fields[1]);
      await button(page, '取消').click();
      await button(page, '保存并重启守护服务').click();
      await button(page, '查看本次部署诊断').click();
      await expect(page.locator('.log-drawer')).toHaveCSS('background-color', surface);
      await expect(page.locator('.log-drawer')).toHaveCSS('opacity', '1');
      await expect(page.locator('.sk-dialog-overlay').last()).toHaveCSS('opacity', '1');
      await expect(page.locator('.diagnostic-text mark')).toBeVisible();
      expect(await contrast(page, '.diagnostic-text mark'), mode + ' 事务高亮').toBeGreaterThanOrEqual(4.5);
      const wrap = page.locator('.wrap-toggle');
      for (const pressed of [true, false]) {
        await expect(wrap).toHaveAttribute('aria-pressed', String(pressed));
        await readable('.wrap-toggle');
        await wrap.click();
      }
      expect(await contrast(page, '.diagnostic-privacy'), mode + ' 脱敏提示').toBeGreaterThanOrEqual(4.5);
    }
  });
}

test('双层半透明面板只合成各自之前的可见遮罩，忽略已关闭和隐藏的层', async ({page}) => {
  await page.setContent(`
    <html style="background:white;color:black"><body>
      <div class="sk-dialog-overlay" style="background:rgba(15,15,15,.5)"></div>
      <div class="sk-dialog-content" style="background:rgba(255,255,255,.5)"><span id="first">底层</span></div>
      <div class="sk-dialog-overlay" data-state="closed" style="background:black"></div>
      <div class="sk-dialog-overlay" style="display:none;background:black"></div>
      <div class="sk-dialog-overlay" style="visibility:hidden;background:black"></div>
      <div class="sk-dialog-overlay" style="visibility:collapse;background:black"></div>
      <div class="sk-dialog-overlay" style="opacity:0;background:black"></div>
      <div class="sk-dialog-content" style="background:rgba(255,255,255,.1)"><span id="hiddenCheck" style="color:white">不可见遮罩对照</span></div>
      <div class="sk-dialog-overlay" style="background:rgb(31,31,31);opacity:.5"></div>
      <div class="sk-dialog-content" style="background:rgba(255,255,255,.5)"><span id="second">顶层</span></div>
      <span id="one" style="background:rgb(195,195,195)">单层参考</span>
      <span id="two" style="background:rgb(169,169,169)">双层参考</span>
      <span id="whiteOnFirst" style="background:rgb(147,147,147);color:white">单层白字参考</span>
    </body></html>`);
  expect(await contrast(page, '#first')).toBeCloseTo(await contrast(page, '#one'), 6);
  expect(await contrast(page, '#second')).toBeCloseTo(await contrast(page, '#two'), 6);
  expect(await contrast(page, '#hiddenCheck')).toBeCloseTo(await contrast(page, '#whiteOnFirst'), 6);
  await page.setContent(`
    <html style="background:white"><body>
      <div class="sk-dialog-overlay" style="display:none;background:black"></div>
      <div class="sk-dialog-overlay" style="visibility:hidden;background:black"></div>
      <div class="sk-dialog-overlay" style="visibility:collapse;background:black"></div>
      <div class="sk-dialog-overlay" style="opacity:0;background:black"></div>
      <div class="sk-dialog-content" style="background:rgba(255,255,255,.1)"><span id="pureWhite" style="color:white">纯白无遮罩</span></div>
    </body></html>`);
  expect(await contrast(page, '#pureWhite')).toBeCloseTo(1, 6);
  await page.setContent(`
    <html style="background:white"><body>
      <span id="selfOp" style="color:black;opacity:.4">自身透明</span>
      <span id="selfRef" style="color:rgb(153,153,153)">自身参考</span>
      <div class="sk-dialog-content" style="background:white;opacity:.4">
        <span id="panelText" style="color:black">面板文字</span>
        <span id="panelBorder" style="border-left:2px solid black;background:yellow">面板边框</span>
        <span id="panelFill" style="background:black">面板填充</span>
      </div>
      <span id="borderOp" style="border-left:2px solid black;background:yellow;opacity:.4">边框透明</span>
      <span id="borderRef" style="border-left:2px solid rgb(153,153,153)">边框参考</span>
      <span id="fillOp" style="background:black;opacity:.4">填充透明</span>
      <span id="fillRef" style="background:rgb(153,153,153)">填充参考</span>
    </body></html>`);
  expect(await contrast(page, '#selfOp')).toBeCloseTo(2.849, 2);
  expect(await contrast(page, '#selfOp')).toBeCloseTo(await contrast(page, '#selfRef'), 6);
  expect(await contrast(page, '#panelText')).toBeCloseTo(await contrast(page, '#selfRef'), 6);
  expect(await contrast(page, '#borderOp', 'border')).toBeCloseTo(2.849, 2);
  expect(await contrast(page, '#borderOp', 'border')).toBeCloseTo(await contrast(page, '#borderRef', 'border'), 6);
  expect(await contrast(page, '#panelBorder', 'border')).toBeCloseTo(await contrast(page, '#borderRef', 'border'), 6);
  expect(await contrast(page, '#fillOp', 'fill')).toBeCloseTo(2.849, 2);
  expect(await contrast(page, '#fillOp', 'fill')).toBeCloseTo(await contrast(page, '#fillRef', 'fill'), 6);
  expect(await contrast(page, '#panelFill', 'fill')).toBeCloseTo(await contrast(page, '#fillRef', 'fill'), 6);
  await page.setContent(`
    <html style="background:black"><body>
      <div class="sk-dialog-content" style="background:white;opacity:.4">
        <span id="darkPanelText" style="color:black">黑底半透明白面板黑字</span>
      </div>
      <span id="darkPanelRef" style="background:rgb(102,102,102);color:black">黑底参考</span>
    </body></html>`);
  expect(await contrast(page, '#darkPanelText')).toBeCloseTo(await contrast(page, '#darkPanelRef'), 6);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="opacity:.4">
        <div class="sk-dialog-content" style="background:white"><span id="wrappedModal" style="color:black">外层包裹模态</span></div>
      </div>
      <span id="wrappedRef" style="color:rgb(153,153,153)">参考</span>
    </body></html>`);
  expect(await contrast(page, '#wrappedModal')).toBeCloseTo(await contrast(page, '#wrappedRef'), 6);
  await page.setContent(`
    <html style="background:white"><body style="opacity:.4">
      <div class="sk-dialog-content" style="background:white"><span id="bodyOpModal" style="color:black">body透明模态</span></div>
    </body></html>`);
  expect(await contrast(page, '#bodyOpModal')).toBeCloseTo(2.849028, 5);
  await page.setContent(`
    <html style="background:rgb(160,160,160)"><body>
      <span id="borderBox" style="background:white;border-left:2px solid rgba(0,0,0,.6)">border-box边框</span>
      <span id="borderBoxRef" style="border-left:2px solid rgb(102,102,102)">border-box参考</span>
      <span id="paddingBox" style="background:white;background-clip:padding-box;border-left:2px solid rgba(0,0,0,.6)">padding-box边框</span>
      <span id="paddingBoxRef" style="border-left:2px solid rgb(64,64,64)">padding-box参考</span>
    </body></html>`);
  expect(await contrast(page, '#borderBox', 'border')).toBeCloseTo(2.195747, 5);
  expect(await contrast(page, '#borderBox', 'border')).toBeCloseTo(await contrast(page, '#borderBoxRef', 'border'), 6);
  expect(await contrast(page, '#paddingBox', 'border')).toBeCloseTo(3.964992, 5);
  expect(await contrast(page, '#paddingBox', 'border')).toBeCloseTo(await contrast(page, '#paddingBoxRef', 'border'), 6);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="opacity:.4">
        <div class="sk-dialog-overlay" style="background:black"></div>
      </div>
      <div class="sk-dialog-content" style="background:transparent"><span id="sharedOne" style="color:white">共享单遮罩</span></div>
    </body></html>`);
  const sharedSingle = await contrast(page, '#sharedOne');
  expect(sharedSingle).toBeCloseTo(2.849028, 5);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="opacity:.4">
        <div class="sk-dialog-overlay" style="background:black"></div>
        <div class="sk-dialog-overlay" style="background:black"></div>
      </div>
      <div class="sk-dialog-content" style="background:transparent"><span id="sharedTwo" style="color:white">共享双遮罩</span></div>
    </body></html>`);
  expect(await contrast(page, '#sharedTwo')).toBeCloseTo(sharedSingle, 6);
  await page.setContent(`
    <html style="background:rgb(160,160,160)"><body>
      <span id="multiBorderLast" style="background:linear-gradient(transparent,transparent),white;background-clip:padding-box,border-box;border-left:2px solid rgba(0,0,0,.6)">多层末层border-box</span>
      <span id="multiPaddingLast" style="background:linear-gradient(transparent,transparent),white;background-clip:border-box,padding-box;border-left:2px solid rgba(0,0,0,.6)">多层末层padding-box</span>
      <span id="multiRepeatClip" style="background-image:linear-gradient(transparent,transparent),linear-gradient(transparent,transparent),none;background-color:white;background-clip:padding-box,border-box;border-left:2px solid rgba(0,0,0,.6)">三层循环padding-box</span>
    </body></html>`);
  expect(await contrast(page, '#multiBorderLast', 'border')).toBeCloseTo(2.195747, 5);
  expect(await contrast(page, '#multiPaddingLast', 'border')).toBeCloseTo(3.964992, 5);
  expect(await contrast(page, '#multiRepeatClip', 'border')).toBeCloseTo(3.964992, 5);
  await page.setContent(`
    <html style="background:white"><body>
      <div class="sk-dialog-content" style="background:white">
        <div class="sk-dialog-overlay" style="background:black"></div>
        <div class="sk-dialog-content" style="background:transparent"><span id="nestedModalText" style="color:black">嵌套模态黑字</span></div>
      </div>
    </body></html>`);
  expect(await contrast(page, '#nestedModalText')).toBeCloseTo(1, 6);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="visibility:hidden"><div style="visibility:visible"><div class="sk-dialog-overlay" style="background:black"></div></div></div>
      <div class="sk-dialog-content" style="background:transparent"><span id="midVisible" style="color:black">中间节点恢复可见</span></div>
    </body></html>`);
  expect(await contrast(page, '#midVisible')).toBeCloseTo(1, 6);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="visibility:hidden;opacity:.8;background:transparent">
        <div class="sk-dialog-overlay" style="visibility:visible;background:black;opacity:.2"></div>
        <div class="sk-dialog-overlay" style="visibility:visible;background:black;opacity:.375"></div>
      </div>
      <div class="sk-dialog-content" style="background:transparent"><span id="hiddenTransparentBg" style="color:white">隐藏父层透明底</span></div>
    </body></html>`);
  const transparentParentContrast = await contrast(page, '#hiddenTransparentBg');
  expect(transparentParentContrast).toBeCloseTo(2.849028, 5);
  await page.setContent(`
    <html style="background:white"><body>
      <div style="visibility:hidden;opacity:.8;background:black">
        <div class="sk-dialog-overlay" style="visibility:visible;background:black;opacity:.2"></div>
        <div class="sk-dialog-overlay" style="visibility:visible;background:black;opacity:.375"></div>
      </div>
      <div class="sk-dialog-content" style="background:transparent"><span id="hiddenParentBg" style="color:white">隐藏父层黑底不绘制</span></div>
    </body></html>`);
  expect(await contrast(page, '#hiddenParentBg')).toBeCloseTo(transparentParentContrast, 6);
  await page.setContent(`
    <html style="background:rgb(160,160,160)"><body>
      <span id="rawParenUrl" style='background-image:url("data:image/svg+xml,<svg xmlns=%27http://www.w3.org/2000/svg%27><title>(</title></svg>"),none;background-color:white;background-clip:padding-box,border-box;border-left:2px solid rgba(0,0,0,.6)'>括号URL</span>
      <span id="encParenUrl" style='background-image:url("data:image/svg+xml,<svg xmlns=%27http://www.w3.org/2000/svg%27><title>%28</title></svg>"),none;background-color:white;background-clip:padding-box,border-box;border-left:2px solid rgba(0,0,0,.6)'>编码URL</span>
    </body></html>`);
  expect(await contrast(page, '#rawParenUrl', 'border')).toBeCloseTo(2.195747, 5);
  expect(await contrast(page, '#rawParenUrl', 'border')).toBeCloseTo(await contrast(page, '#encParenUrl', 'border'), 6);
});

test('Glass 浅色高级参数叠加退出确认时文字与操作按钮保持可读', async ({page}) => {
  await page.emulateMedia({colorScheme: 'light', reducedMotion: 'reduce'});
  const {close} = await openCloseFixture(page);
  await button(page, '主题').click();
  await page.getByTestId('sukit-theme-preset-glass').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-theme', 'glass');
  await expect(page.locator('html')).toHaveAttribute('data-sukit-mode', 'light');
  await button(page, '高级参数').click();
  await page.locator('input[name=interval]').fill('31');
  await close();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('放弃未保存的更改');
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(page.locator('.sk-dialog-overlay:visible:not([data-state="closed"])')).toHaveCount(2);
  for (const attr of ['aria-labelledby', 'aria-describedby']) {
    const id = await dialog.getAttribute(attr);
    expect(id).toBeTruthy();
    expect(await contrast(page, '[id="' + id + '"]'), attr).toBeGreaterThanOrEqual(4.5);
  }
  expect(await contrast(page, '[role=alertdialog] button[data-variant]')).toBeGreaterThanOrEqual(4.5);
});

test('强制颜色保留开关轨道、滑块和鼠标选中的活动行', async ({page}) => {
  await page.emulateMedia({forcedColors: 'active', reducedMotion: 'reduce'});
  await open(page, 'installed');
  const toggle = page.getByRole('switch');
  const thumb = toggle.locator('span');
  await expect(thumb).toBeVisible();
  const start = (await thumb.boundingBox())!.x;
  for (const checked of [false, true]) {
    if (checked) await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', String(checked));
    for (const selector of ['[role=switch]', '[role=switch] > span']) {
      await expect.poll(() => contrast(page, selector, 'fill')).toBeGreaterThanOrEqual(3);
    }
  }
  await expect.poll(async () => (await thumb.boundingBox())!.x).toBeGreaterThan(start);
  const active = page.getByRole('listitem').nth(1);
  await active.click();
  await expect(active).toHaveAttribute('data-active', 'true');
  await expect(active).toHaveCSS('outline-style', 'solid');
  await expect(active).toHaveCSS('outline-width', '2px');
});

test('窄屏检测摘要出现、更新和清除时刷新与检测按钮横向位移为零', async ({page}) => {
  await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const positions = () => page.locator('.adapter-picker .adapter-refresh, .adapter-picker .probe-button')
    .evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().x));
  const summary = page.locator('.probe-summary');
  for (const [width, height] of [[760, 640], [920, 640], [1024, 720], [1199, 720]]) {
    await page.setViewportSize({width, height});
    await open(page, 'installed');
    const initial = await positions();
    expect(initial).toHaveLength(2);
    await button(page, '检测网络').click();
    await expect(summary).toContainText('正在验证目标');
    expect(await positions()).toEqual(initial);
    await page.clock.runFor(200);
    await expect(summary).toContainText('公网目标可达');
    expect(await positions()).toEqual(initial);
    await choose(page, '无线网卡', /AC1300/);
    await expect(summary).toHaveCount(0);
    expect(await positions()).toEqual(initial);
  }
});

test('首屏可操作，版心、滚动表头及相邻高度连续对齐', async ({page}) => {
  await open(page, 'installed');
  let previous = 0;
  for (const [width, height] of [[1920, 1080], [1440, 900], [1440, 901], [1280, 820], [1280, 800], [1024, 768], [920, 640], [800, 600]]) {
    await page.setViewportSize({width, height});
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const edges = ['.header-content', '.overview', '.workspace-body', '.operation-bar']
        .map(s => [rect(s).left, rect(s).right]);
      const footer = rect('.operation-bar > span');
      const bottom = Math.min(rect('.profile-scroll').bottom, rect('.workspace').bottom);
      const rows = [...document.querySelectorAll('.profile-row')].filter(el => {
        const row = el.getBoundingClientRect();
        return row.top >= rect('.profile-columns').bottom && row.bottom <= bottom;
      });
      return {edges, center: (footer.left + footer.right) / 2, count: rows.length,
        topDelta: rect('.observations').top - rect('.profiles').top,
        scroll: document.querySelector('.workspace')!.scrollTop};
    });
    expect(layout.scroll).toBe(0);
    if (width >= 1200) expect(layout.topDelta).toBe(0);
    expect(layout.count, width + '×' + height).toBeGreaterThanOrEqual(4);
    if (height === 901) expect(layout.count).toBeGreaterThanOrEqual(previous);
    previous = layout.count;
    expect(layout.center).toBeCloseTo(width / 2, 1);
    for (const edges of layout.edges) expect(edges).toEqual(layout.edges[0]);
    await expect(button(page, '检测网络')).toBeInViewport({ratio: 1});
    await expect(button(page, '检测网络')).toBeEnabled();
    if (width === 920) {
      await button(page, '检测网络').click();
      await expect(page.locator('.probe-result')).toContainText('公网目标可达');
      await expect(page.locator('.probe-summary')).toContainText(/公网目标可达 · [0-9]+ ms/);
      await expect(page.locator('.probe-summary')).toBeInViewport({ratio: 1});
      await expect(button(page, '检测网络')).toBeFocused();
      expect(await page.locator('.workspace').evaluate(el => el.scrollTop)).toBe(0);
      await page.keyboard.press('Tab');
      await expect(button(page, '详情')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#manual-probe')).toBeInViewport({ratio: 1});
      await expect(page.locator('#manual-probe')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(button(page, '高级参数')).toBeFocused();
      expect(await page.locator('.workspace').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await page.locator('.workspace').evaluate(el => {el.scrollTop = 0;});
    }
  }
  await page.setViewportSize({width: 1280, height: 800});
  await open(page, 'capacity');
  const columns = await page.locator('.profile-scroll').evaluate(list => {
    list.scrollTop = 200;
    const header = list.querySelector('.profile-columns')!;
    const bounds = (el: Element) => [...el.children].map(child => {
      const {x, width} = child.getBoundingClientRect();
      return [x, width];
    });
    return {top: header.getBoundingClientRect().top - list.getBoundingClientRect().top, scroll: list.scrollTop,
      header: bounds(header), row: bounds(list.querySelector('.profile-row')!)};
  });
  expect(columns.scroll).toBeGreaterThan(0);
  expect(columns.top).toBe(0);
  expect(columns.header).toEqual(columns.row);
});

for (const scale of [1.5, 2]) {
  test.describe('DPI ' + scale, () => {
    test.use({deviceScaleFactor: scale});
    test('主界面与弹窗关键控件不重叠、无水平溢出', async ({page}) => {
      await open(page, 'installed');
      expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);
      for (const [width, height] of [[1680, 1120], [1366, 768], [1200, 800], [1100, 720], [1024, 720], [920, 640], [800, 600]]) {
        await page.setViewportSize({width, height});
        await expect(page.locator('.operation-bar')).toBeInViewport({ratio: 1});
        await button(page, '高级参数').click();
        await choose(page, '探测模式', /Custom/);
        await page.getByRole('textbox', {name: '主机 / IP'}).fill('a'.repeat(256));
        const issues = await page.evaluate(() => {
          const failures: string[] = [];
          for (const selector of ['html', '.workspace', '.profile-scroll', '.advanced-body', '.target-editor',
            '.advanced-footer', '.app-header', '.operation-bar', '.profile-toolbar', '[role=dialog]']) {
            const el = document.querySelector(selector)!;
            if (el.scrollWidth > el.clientWidth + 1) failures.push(selector);
          }
          for (const selector of ['.header-tools', '.operation-bar', '.adapter-picker', '.toolbar-actions', '.dialog-actions',
            '.advanced-fields', '.policy-fields', '.endpoint-bar', '.target-fields']) {
            const group = document.querySelector(selector)!;
            const controls = [...group.children].map(el => el.getBoundingClientRect());
            for (const [i, a] of controls.entries()) {
              if (a.left < 0 || a.right > innerWidth || controls.slice(i + 1).some(b =>
                Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
                Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top))) failures.push(selector);
            }
          }
          return failures;
        });
        expect(issues, width + '×' + height).toEqual([]);
        await expect(button(page, '取消')).toBeInViewport({ratio: 1});
        await button(page, '取消').click();
      }
    });
  });
}

test('高级参数、日志和主题连续开关 20 轮后键盘焦点回落', async ({page}) => {
  test.setTimeout(90000);
  await open(page, 'installed');
  for (let i = 0; i < 20; i++) {
    for (const name of ['高级参数', '查看日志', '主题']) {
      const trigger = button(page, name);
      await trigger.press('Enter');
      const overlay = name === '主题' ? page.locator('.theme-menu') : page.getByRole('dialog');
      await expect(overlay).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(overlay).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

test('宽屏侧栏、中屏双列与小窗口堆叠均能完整滚动', async ({page}) => {
  await open(page, 'installed');
  for (const [width, height] of [[1680, 1120], [1366, 768], [1200, 800], [1100, 720], [1024, 720], [920, 640], [800, 600]]) {
    await page.setViewportSize({width, height});
    const layout = await page.evaluate(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const workspace = document.querySelector('.workspace')!;
      workspace.scrollTop = workspace.scrollHeight;
      return {
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, workspace.scrollWidth - workspace.clientWidth),
        visible: rect('.policy-summary').bottom <= rect('.operation-footer').top + 1 && rect('.operation-bar').bottom <= innerHeight,
        side: rect('.observations').width,
        double: rect('.observation').top === rect('.observation:nth-child(2)').top,
      };
    });
    expect(layout.overflow, String(width)).toBe(0);
    expect(layout.visible, String(width)).toBe(true);
    if (width >= 1200) {
      expect(layout.side).toBeGreaterThanOrEqual(340);
      expect(layout.side).toBeLessThanOrEqual(380);
    } else expect(layout.double).toBe(width >= 1024);
  }
});

test('桌面一体化自绘标题栏在十组配色下与顶栏零色差、满足窗口按钮键盘焦点对比度与 920×640 首屏预算及关闭流程', async ({page}) => {
  await page.setViewportSize({width: 920, height: 640});
  await page.goto('/?fixture=installed&desktop=1');
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();
  for (const preset of presets) {
    for (const label of ['浅色', '深色'] as const) {
      await button(page, '主题').click();
      await page.getByTestId('sukit-theme-preset-' + preset).click();
      await page.getByText(label, {exact: true}).click();
      await page.keyboard.press('Escape');

      expect(await contrast(page, '.suwifi-window-title'), preset + label + ' 标题').toBeGreaterThanOrEqual(4.5);
      const brandIcon = await page.locator('.suwifi-brand-mark img.suwifi-brand-icon').evaluate((img: HTMLImageElement) => {
        const r = img.getBoundingClientRect();
        return {complete: img.complete, nw: img.naturalWidth, nh: img.naturalHeight, w: Math.round(r.width), h: Math.round(r.height)};
      });
      expect(brandIcon, preset + label + ' 品牌图标').toEqual({complete: true, nw: 32, nh: 32, w: 18, h: 18});
      expect(await contrast(page, '.suwifi-titlebar button[aria-label="最小化"]'), preset + label + ' 窗口按钮').toBeGreaterThanOrEqual(4.5);

      // F-03: verify keyboard :focus-visible outline >= 3:1 contrast on window buttons across all 10 palettes.
      await page.evaluate(() => document.documentElement.removeAttribute('data-ui-input-modality'));
      for (const aria of ['最小化', '最大化', '关闭窗口']) {
        const winBtn = page.locator(`.suwifi-titlebar button[aria-label="${aria}"]`);
        await winBtn.focus();
        const ringRatio = await page.evaluate(selector => {
          const channels = (raw: string) => (raw.match(/[\d.]+/g) ?? []).map(Number);
          const lum = (rgb: number[]) => rgb.slice(0, 3).reduce((s, c, i) => {
            const v = c / 255;
            const l = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            return s + l * [0.2126, 0.7152, 0.0722][i];
          }, 0);
          const blend = (top: number[], bottom: number[]) => {
            const a = top[3] ?? 1;
            return [0, 1, 2].map(i => top[i] * a + bottom[i] * (1 - a));
          };
          const el = document.querySelector<HTMLElement>(selector)!;
          const tb = document.querySelector<HTMLElement>('.suwifi-titlebar')!;
          const st = getComputedStyle(el);
          if (st.outlineStyle !== 'solid' || Number.parseFloat(st.outlineWidth) < 2) return 0;
          const bg = blend(channels(getComputedStyle(tb).backgroundColor), channels(getComputedStyle(document.body).backgroundColor));
          const fg = blend(channels(st.outlineColor), bg);
          const a = lum(fg);
          const b = lum(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }, `.suwifi-titlebar button[aria-label="${aria}"]`);
        expect(ringRatio, `${preset}${label} ${aria} 焦点环`).toBeGreaterThanOrEqual(3);
      }

      // R4-09: verify .sk-toggle keyboard :focus-visible outline >= 3:1 contrast in BOTH unchecked and checked states across all 10 palettes.
      const toggle = page.getByRole('switch');
      await toggle.focus();
      await page.keyboard.press('ArrowRight');
      for (const checked of [false, true]) {
        if (checked) await page.keyboard.press('Space');
        await expect(toggle).toHaveAttribute('aria-checked', String(checked));
        const toggleRingRatio = await page.evaluate(() => {
          const channels = (raw: string) => (raw.match(/[\d.]+/g) ?? []).map(Number);
          const lum = (rgb: number[]) => rgb.slice(0, 3).reduce((s, c, i) => {
            const v = c / 255;
            const l = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            return s + l * [0.2126, 0.7152, 0.0722][i];
          }, 0);
          const blend = (top: number[], bottom: number[]) => {
            const a = top[3] ?? 1;
            return [0, 1, 2].map(i => top[i] * a + bottom[i] * (1 - a));
          };
          const el = document.querySelector<HTMLElement>('[role="switch"]')!;
          const card = document.querySelector<HTMLElement>('.profiles')!;
          const st = getComputedStyle(el);
          if (st.outlineStyle !== 'solid' || Number.parseFloat(st.outlineWidth) < 2) return 0;
          const bg = blend(channels(getComputedStyle(card).backgroundColor), channels(getComputedStyle(document.body).backgroundColor));
          const fg = blend(channels(st.outlineColor), bg);
          const a = lum(fg);
          const b = lum(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
        expect(toggleRingRatio, `${preset}${label} 开关(${checked ? '开' : '关'})焦点环`).toBeGreaterThanOrEqual(3);
        if (checked) await page.keyboard.press('Space');
      }

      const seamAndBudget = await page.evaluate(() => {
        const tb = document.querySelector<HTMLElement>('.suwifi-titlebar')!;
        const hd = document.querySelector<HTMLElement>('.app-header')!;
        const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const bottom = Math.min(rect('.profile-scroll').bottom, rect('.workspace').bottom);
        const rows = [...document.querySelectorAll('.profile-row')].filter(el => {
          const r = el.getBoundingClientRect();
          return r.top >= rect('.profile-columns').bottom && r.bottom <= bottom;
        }).length;
        return {
          sameBg: getComputedStyle(tb).backgroundColor === getComputedStyle(hd).backgroundColor,
          seamDelta: Math.abs(hd.getBoundingClientRect().top - tb.getBoundingClientRect().bottom),
          rows,
        };
      });
      expect(seamAndBudget.sameBg, preset + label).toBe(true);
      expect(seamAndBudget.seamDelta, preset + label).toBe(0);
      expect(seamAndBudget.rows, preset + label + ' 920×640 首屏行数').toBeGreaterThanOrEqual(4);
      await expect(button(page, '检测网络')).toBeInViewport({ratio: 1});
    }
  }

  // F-03 forced-colors: active focus outline on all 3 window buttons matches Highlight system color.
  await page.emulateMedia({forcedColors: 'active'});
  await page.evaluate(() => document.documentElement.removeAttribute('data-ui-input-modality'));
  const highlightColor = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.outline = '2px solid Highlight';
    document.body.append(probe);
    const color = getComputedStyle(probe).outlineColor;
    probe.remove();
    return color;
  });
  for (const aria of ['最小化', '最大化', '关闭窗口']) {
    const winBtn = page.locator(`.suwifi-titlebar button[aria-label="${aria}"]`);
    await winBtn.focus();
    if (aria === '关闭窗口') await winBtn.hover();
    await expect(winBtn).toHaveCSS('outline-style', 'solid');
    await expect(winBtn).toHaveCSS('outline-width', '2px');
    await expect(winBtn).toHaveCSS('outline-color', highlightColor);
  }
  const hcToggle = page.getByRole('switch');
  await hcToggle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(hcToggle).toHaveCSS('outline-style', 'solid');
  await expect(hcToggle).toHaveCSS('outline-width', '2px');
  await expect(hcToggle).toHaveCSS('outline-color', highlightColor);

  // Round-9 F-08: forced-colors keyboard focus outline (Highlight) and distinct SelectedItem indicator on segmented controls
  // in both ThemeMenu (close preference) and AdvancedDialog (Custom endpoint protocol/scope).
  const themeBtn = button(page, '主题');
  await themeBtn.focus();
  await page.keyboard.press('Enter');
  const trayRadio = page.getByRole('radio', {name: '最小化到托盘'});
  const exitRadio = page.getByRole('radio', {name: '直接退出'});
  await trayRadio.focus();
  await expect(trayRadio).toHaveCSS('outline-style', 'solid');
  await expect(trayRadio).toHaveCSS('outline-width', '2px');
  await expect(trayRadio).toHaveCSS('outline-color', highlightColor);
  const segBgs = await page.evaluate(() => {
    const radios = [...document.querySelectorAll<HTMLElement>('.close-preference [role="radio"]')];
    return radios.map(el => getComputedStyle(el).backgroundColor);
  });
  expect(segBgs.length).toBe(2);
  expect(segBgs[0]).not.toBe(segBgs[1]);
  // Round-10 F-10: selected segmented control matches SelectedItem / SelectedItemText in both light and dark modes,
  // including while hovered (:hover).
  const hcSelectedColors = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.forcedColorAdjust = 'none';
    probe.style.backgroundColor = 'SelectedItem';
    probe.style.color = 'SelectedItemText';
    document.body.append(probe);
    const cs = getComputedStyle(probe);
    const colors = {bg: cs.backgroundColor, fg: cs.color};
    probe.remove();
    return colors;
  });
  const prevMode = await page.evaluate(() => document.documentElement.getAttribute('data-sukit-mode'));
  for (const mode of ['light', 'dark'] as const) {
    await page.evaluate(m => document.documentElement.setAttribute('data-sukit-mode', m), mode);
    await expect(trayRadio).toHaveCSS('background-color', hcSelectedColors.bg);
    await expect(trayRadio).toHaveCSS('color', hcSelectedColors.fg);
    await trayRadio.hover();
    await expect(trayRadio).toHaveCSS('background-color', hcSelectedColors.bg);
    await expect(trayRadio).toHaveCSS('color', hcSelectedColors.fg);
  }
  await page.evaluate(m => {
    if (m === null) document.documentElement.removeAttribute('data-sukit-mode');
    else document.documentElement.setAttribute('data-sukit-mode', m);
  }, prevMode);
  await expect(exitRadio).toBeVisible();
  await page.keyboard.press('Escape');

  const advBtn = button(page, '高级参数');
  await advBtn.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('combobox', {name: '探测模式'}).click();
  await page.getByRole('option', {name: 'Custom · 自定义'}).click();
  await page.evaluate(() => document.documentElement.removeAttribute('data-ui-input-modality'));
  for (const segName of ['TLS', '自动']) {
    const segItem = page.getByRole('radio', {name: segName});
    await segItem.focus();
    await segItem.evaluate(el => el.removeAttribute('data-pointer-focus'));
    await expect(segItem).toHaveCSS('outline-style', 'solid');
    await expect(segItem).toHaveCSS('outline-width', '2px');
    await expect(segItem).toHaveCSS('outline-color', highlightColor);
  }
  await button(page, '取消').click();
  await expect(page.locator('.advanced-dialog')).toHaveCount(0);

  await page.mouse.move(0, 0);
  await page.emulateMedia({forcedColors: 'none'});

  // F-07A & F-07B: desktop=1 preview close lifecycle handles observable tray hide/restore (preserving drafts),
  // clean exit, dirty exit cancel, and dirty confirm (clearing beforeunload protection) without runtime error.
  await page.getByRole('switch').click();
  await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await button(page, '关闭窗口').click();
  await expect(page.getByRole('status')).toContainText('SuWifi 已最小化至系统托盘');
  // R3-08: browser focus / visibilitychange while in simulated tray must NOT exit tray or resume foreground state.
  expect(await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    return Boolean((window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__);
  })).toBe(true);
  await expect(page.getByRole('status')).toContainText('SuWifi 已最小化至系统托盘');
  await button(page, '显示主窗口').click();
  expect(await page.evaluate(() => Boolean((window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__))).toBe(false);
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();
  await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'true');

  // Undo dirty edit -> clean exit -> reopen.
  await page.getByRole('switch').click();
  await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  await button(page, '主题').click();
  await page.getByRole('radio', {name: '直接退出'}).click();
  await page.keyboard.press('Escape');
  await button(page, '关闭窗口').click();
  await expect(page.getByRole('status')).toContainText('SuWifi 预览窗口已关闭');
  await button(page, '重新打开预览窗口').click();
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();

  // F-09: healthy ?desktop=1 preview minimize button hides to simulated tray and restores cleanly.
  await button(page, '最小化').click();
  await expect(page.getByRole('status')).toContainText('SuWifi 已最小化至系统托盘');
  await button(page, '显示主窗口').click();
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();

  // Dirty edit -> cancel -> confirm discard -> beforeunload must NOT prevent reload/navigation.
  await button(page, '主题').click();
  await page.getByRole('radio', {name: '直接退出'}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('switch').click();
  expect(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable: true})))).toBe(true);
  await button(page, '关闭窗口').click();
  await expect(page.getByRole('alertdialog')).toContainText('放弃未保存的更改？');
  await button(page, '继续编辑').click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await button(page, '关闭窗口').click();
  await button(page, '放弃并关闭').click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('SuWifi 预览窗口已关闭');
  expect(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable: true})))).toBe(false);
  await button(page, '重新打开预览窗口').click();
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();

  // R4-08: ?desktop=1 without native host on static boot-failure shell supports observable tray hide/restore and close/reopen.
  let failPreviewBoot = true;
  await page.route('**/*', route => {
    const url = route.request().url();
    if (failPreviewBoot && (/\/src\/boot\.tsx\b/.test(url) || /\/assets\/boot-[\w-]+\.js$/.test(url))) {
      return route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'throw new Error("模拟无宿主桌面预览启动异常");',
      });
    }
    return route.fallback();
  });
  await page.evaluate(() => localStorage.setItem('suwifi-theme-v2', JSON.stringify({preset: 'paper', mode: 'light', closeAction: 'tray'})));
  await page.addInitScript(() => {
    let resizeListeners = 0;
    const origAdd = window.addEventListener.bind(window);
    const origRemove = window.removeEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === 'resize') resizeListeners += 1;
      return origAdd(type, listener, options);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type === 'resize') resizeListeners = Math.max(0, resizeListeners - 1);
      return origRemove(type, listener, options);
    }) as typeof window.removeEventListener;
    Object.assign(window, {__getResizeListenerCount: () => resizeListeners});
  });
  await page.goto('/?fixture=installed&desktop=1');
  await expect(page.getByRole('alert')).toContainText('模拟无宿主桌面预览启动异常');
  const baselineResizeCount = await page.evaluate(() => (window as unknown as {__getResizeListenerCount: () => number}).__getResizeListenerCount());
  for (let i = 0; i < 4; i++) {
    await button(page, '关闭窗口').click();
    await expect(page.getByRole('status')).toContainText('SuWifi 已最小化至系统托盘');
    await button(page, '显示主窗口').click();
    await expect(page.getByRole('alert')).toContainText('模拟无宿主桌面预览启动异常');
  }
  // F-07: repeated preview minimize/restore cycles on static recovery shell must accumulate zero extra resize listeners.
  expect(await page.evaluate(() => (window as unknown as {__getResizeListenerCount: () => number}).__getResizeListenerCount()))
    .toBe(baselineResizeCount);
  await button(page, '最小化').click();
  await expect(page.getByRole('status')).toContainText('SuWifi 已最小化至系统托盘');
  await button(page, '彻底退出界面').click();
  await expect(page.getByRole('status')).toContainText('SuWifi 预览窗口已关闭');
  failPreviewBoot = false;
  await button(page, '重新打开预览窗口').click();
  await expect(page.locator('.suwifi-titlebar')).toBeVisible();
});
