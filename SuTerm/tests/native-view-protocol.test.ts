import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nativeWindowKinds } from "../src/native-window-registry.ts";
import ts from "typescript";
import { build } from "esbuild";

// Bundle local display modules together, retaining the real shared dependency
// identities used by the encoder's component vocabulary.
const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = join(project, ".local", "native-view-protocol-tests");
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(join(outputRoot, "run-"));
const sukitPath = join(output, "sukit-primitives.mjs");
const sukitBundle = await build({
  entryPoints: [resolve(project, "../SuKit/packages/primitives/src/index.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  loader: { ".css": "empty" },
  banner: { js: 'import { createRequire as __skCr } from "node:module"; const require = __skCr(import.meta.url);' },
  external: ["react", "react/*", "react-dom", "react-dom/*", "lucide-react"],
});
await writeFile(sukitPath, sukitBundle.outputFiles[0].text);
const { Button, TextField } = await import(pathToFileURL(sukitPath).href);
const sukitPlugin = {
  name: "sukit-primitives-shared",
  setup(b: import("esbuild").PluginBuild) {
    b.onResolve({ filter: /^@sukit\/primitives$/ }, () => ({ path: pathToFileURL(sukitPath).href, external: true }));
  },
};
const modulePath = join(output, "protocol.mjs");
const protocolBundle = await build({
  entryPoints: [join(project, "src", "native-view-protocol.tsx")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  loader: { ".css": "empty" },
  plugins: [sukitPlugin],
  external: ["react", "react/*", "lucide-react"],
});
await writeFile(modulePath, protocolBundle.outputFiles[0].text);
const protocol = await import(pathToFileURL(modulePath).href);
const { createViewEncoder, NativeAuthentication, encodeNativeEventArgs, decodeNativeEventArgs } = protocol;

test("jump routing and sync views serialize as registered primitives with narrow native capabilities", async () => {
  const bundled = await build({stdin:{contents:`export {sshRouteEditorView} from ${JSON.stringify(join(project,"src/SshRouteEditor.tsx"))}; export {sshConfigSyncView} from ${JSON.stringify(join(project,"src/SshConfigSync.tsx"))};`,resolveDir:project,loader:"ts"},
    bundle:true,platform:"node",format:"esm",write:false,plugins:[sukitPlugin],external:["react","react/*"],loader:{".css":"empty"}});
  const file=join(output,"routing-views.mjs");await writeFile(file,bundled.outputFiles[0].text);
  const views=await import(pathToFileURL(file).href);const encoder=createViewEncoder();let selected="";
  const tree=views.sshRouteEditorView({route:{mode:"direct"},alias:"vps",configHosts:[{alias:"jump-us",address:"test",port:22,user:"user",route:{mode:"direct"}}],hosts:[],isJumpHost:false,jumpDisabled:false,references:[],disabled:false,
    onChange:(value:{mode:string})=>{selected=value.mode;},onPoolChange:()=>{}});
  const view=encoder.encodeView({tree});const encoded=JSON.stringify(view.tree);assert.match(encoded,/连接路由/u);assert.doesNotMatch(encoded,/SshRouteEditor/u);
  const find=(value:any):any=>value?.type==="SelectField"&&value.props?.label==="连接路由"?value:Array.isArray(value)?value.map(find).find(Boolean):value&&typeof value==="object"?Object.values(value).map(find).find(Boolean):null;
  const handler=find(view.tree).props.onValueChange.id;encoder.handlers.get(handler)("jump");assert.equal(selected,"jump");assert.throws(()=>encoder.handlers.get(handler)({mode:"jump"}));
  assert.doesNotThrow(()=>encoder.encodeView({tree:views.sshConfigSyncView({hosts:[],configHosts:[],onEdit:()=>{},onCreate:()=>{}})}));
});
const ids = (value: unknown): string[] => {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(ids);
  const object = value as Record<string, unknown>;
  return object.$native === "handler" ? [String(object.id)] : Object.values(object).flatMap(ids);
};

test("stable field capabilities call the latest callback, while keyed targets and actions retire capabilities", () => {
  const encoder = createViewEncoder();
  let result = "";
  const initial = encoder.encodeView({ tree: h(Fragment, null,
    h(TextField, { label: "主机名", value: "a", onChange: () => { result = "old"; } }),
    h(Button, { key: "job-1", onClick: () => { result = "first job"; } }, "删除")) });
  const [fieldId, buttonId] = ids(initial.tree);
  const updated = encoder.encodeView({ tree: h(Fragment, null,
    h(TextField, { label: "主机名", value: "abc", onChange: () => { result = "new"; } }),
    h(Button, { key: "job-2", onClick: () => { result = "second job"; } }, "删除")) });
  assert.equal(ids(updated.tree)[0], fieldId);
  encoder.handlers.get(fieldId)(decodeNativeEventArgs(encodeNativeEventArgs([{ target: { value: "abc" }, preventDefault() {} }]))[0]); assert.equal(result, "new");
  assert.equal(encoder.handlers.has(buttonId), false);
  const secondId = ids(updated.tree)[1];
  encoder.encodeView({ tree: h(Button, { key: "job-2", onClick: () => {} }, "从头重新传输") });
  assert.equal(encoder.handlers.has(secondId), false);
  encoder.reset(); assert.equal(encoder.handlers.size, 0);
});

test("command reordering has a scoped capability with three validated arguments", () => {
  const encoder = createViewEncoder();
  const { ShellCommandList } = protocol.nativeViewComponents;
  const calls: unknown[][] = [];
  const view = (scope: string) => ({ tree: h(ShellCommandList, { "data-reorder-scope": scope, onReorder: (...args: unknown[]) => calls.push(args) }) });
  const [id] = ids(encoder.encodeView(view("initial")).tree);
  assert.equal(ids(encoder.encodeView(view("initial")).tree)[0], id);
  const reorder = encoder.handlers.get(id);
  for (const args of [["one", "two"], ["one", "two", "inside"], ["one", "one", "before"], ["", "two", "before"], [25, "two", "before"]]) {
    assert.throws(() => reorder(...args), /onReorder/);
  }
  reorder("one", "two", "after");
  assert.deepEqual(calls, [["one", "two", "after"]]);
  const [next] = ids(encoder.encodeView(view("changed")).tree);
  assert.notEqual(next, id);
  assert.equal(encoder.handlers.has(id), false);
  assert.throws(() => encoder.encodeView({ tree: h("div", { onReorder: () => undefined }) }), /未登记属性/);
});

test("the command library previews live card collisions and Escape cancels drags in both display surfaces", { timeout: 30_000 }, async () => {
  const { chromium, expect } = await import("@playwright/test");
  const bundle = await build({
    stdin: { resolveDir: project, sourcefile: "command-library-fixture.tsx", loader: "tsx", contents: `
      import React, { useRef, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Dialog, TooltipProvider } from '@sukit/primitives';
      import '@sukit/primitives/styles.css';
      import { ShellCommands } from './src/ShellCommands';
      import { CommandRepositoryStore, commandStorageKey, exportCommands } from './src/command-storage';
      import { CommandHistoryStore } from './src/command-history';
      import { NativeWindowSurface } from './src/native-window-client';
      import { createViewEncoder, decodeNativeEventArgs, encodeNativeEventArgs } from './src/native-view-protocol';

      const base = { group: 'Fixture group', description: 'Synthetic test command', pinned: false, hostIds: [], hostGroups: [] };
      localStorage.setItem(commandStorageKey, exportCommands([
        { ...base, id: 'first', name: 'First command', template: 'echo {{arg}}\\necho second line', parameters: [{ name: 'arg', label: 'Fixture argument', kind: 'text', required: false }] },
        { ...base, id: 'second', name: 'Second command', description: '', template: 'echo selectable fixture', hostGroups: ['legacy,group'], parameters: [] },
      ]));
      const repository = new CommandRepositoryStore({ withLock: async action => {
        if (window.__holdCommandSave) await new Promise(resolve => { window.__resumeCommandSave = resolve; });
        return action();
      } }), history = new CommandHistoryStore();
      const encoder = createViewEncoder(), sends = window.__commandSends = [];
      const reorders = window.__commandReorders = [];
      const embedded = new URLSearchParams(location.search).has('embedded');
      window.__commandClosed = false;
      function View() {
        const revision = useRef(0);
        const [open, setOpen] = useState(true);
        const tree = ShellCommands({ repository, history,
          target: { hostId: 'fixture', group: '', connectionId: 'fixture', channelId: 'fixture', attempt: '1', connected: true, shell: 'bash' },
          broadcastTargets: [{ sessionId: 'broadcast-fixture', attempt: 1, label: 'Broadcast fixture', shell: 'bash', hostId: 'fixture', group: '' }],
          onSend: async ({ execute }) => { sends.push(execute); },
        });
        if (embedded) return <Dialog open={open} modal={false} title="Command library fixture" onOpenChange={setOpen}>{tree}</Dialog>;
        const encoded = encoder.encodeView({ tree });
        return <div className="native-window-client"><NativeWindowSurface revision={++revision.current}
          view={{ kind: 'shell-commands', lease: 'fixture', title: 'Command library fixture', tree: encoded.tree, modal: false, blocked: false }}
          onClose={() => { window.__commandClosed = true; }} send={async (id, args) => {
            if (args.length === 3) reorders.push(args);
            return { result: await encoder.handlers.get(id)(...decodeNativeEventArgs(encodeNativeEventArgs(args))) };
          }} />
        </div>;
      }
      createRoot(document.getElementById('root')).render(<TooltipProvider delayDuration={0}><View /></TooltipProvider>);
    ` },
    bundle: true, platform: "browser", format: "esm", outdir: output, write: false,
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://localhost/**", route => {
      const extension = new URL(route.request().url()).pathname.split(".").at(-1);
      const asset = bundle.outputFiles.find(file => file.path.endsWith(`.${extension}`));
      return route.fulfill(asset
        ? { contentType: extension === "css" ? "text/css" : "text/javascript", body: asset.text }
        : { contentType: "text/html", body: '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' });
    });
    await page.goto("http://localhost/command-library/");
    const cards = page.locator(".shell-command-card");
    const firstTitle = page.getByRole("button", { name: "First command", exact: true });
    const secondTitle = page.getByRole("button", { name: "Second command", exact: true });
    const first = cards.filter({ has: firstTitle }), second = cards.filter({ has: secondTitle });
    const argument = page.getByRole("textbox", { name: "Fixture argument" });
    const broadcast = page.getByRole("checkbox", { name: /发送至 广播组/ });
    const fill = page.getByRole("button", { name: "填入终端", exact: true });
    const execute = page.getByRole("button", { name: "执行命令", exact: true });
    await expect(firstTitle).toBeVisible();
    const sort = page.getByRole("button", { name: "命令排序", exact: true });
    const cardNames = cards.locator(".shell-command-title");
    await sort.click();
    await page.getByRole("menuitem", { name: "名称（降序）", exact: true }).click();
    await expect(cardNames).toHaveText(["Second command", "First command"]);
    await sort.click();
    await page.getByRole("menuitem", { name: "名称（升序）", exact: true }).click();
    await expect(cardNames).toHaveText(["First command", "Second command"]);
    const firstGrip = first.getByRole("button", { name: "调整「First command」的顺序" });
    const secondGrip = second.getByRole("button", { name: "调整「Second command」的顺序" });
    const reorders = () => page.evaluate(() => (window as Window & { __commandReorders?: unknown[][] }).__commandReorders);
    const dragFrom = async (grip: typeof firstGrip) => {
      await grip.hover();
      await expect(grip).toHaveCSS("opacity", "1");
      await page.mouse.down();
    };
    const dragAfter = async (card: typeof first) => {
      const box = await card.boundingBox();
      assert.ok(box);
      const point = { x: box.x + box.width / 2, y: box.y + box.height * .8 };
      await page.mouse.move(point.x, point.y, { steps: 6 });
      return point;
    };
    await expect(firstGrip).toHaveCSS("opacity", "0.5");
    await expect(firstGrip).toHaveAttribute("data-icon-only", "true");
    await expect(firstGrip).toHaveAttribute("data-variant", "ghost");
    await expect(firstGrip).toHaveAttribute("data-size", "sm");
    await expect(firstGrip).toHaveCSS("cursor", "pointer");
    const gripIcon = firstGrip.locator("svg");
    const defaultStroke = await gripIcon.evaluate(icon => getComputedStyle(icon).strokeWidth);
    assert.notEqual(defaultStroke, "3px");
    const firstAtRest = await first.boundingBox();
    const secondAtRest = await second.boundingBox();
    const gripAtRest = await firstGrip.boundingBox();
    assert.ok(firstAtRest && secondAtRest && gripAtRest && firstAtRest.height !== secondAtRest.height);
    await dragFrom(firstGrip);
    const pointer = await dragAfter(second);
    await expect(second).toHaveAttribute("data-command-drop", "after");
    await expect(firstGrip).toHaveCSS("opacity", "1");
    await expect(firstGrip).toHaveCSS("cursor", "default");
    await expect(second).toHaveCSS("cursor", "default");
    await expect.poll(async () => (await second.boundingBox())!.y).toBeCloseTo(firstAtRest.y, 0);
    await expect.poll(async () => {
      const moved = (await firstGrip.boundingBox())!;
      return moved.y + moved.height / 2;
    }).toBeCloseTo(pointer.y, 0);
    assert.deepEqual(await reorders(), []);
    await page.mouse.move(gripAtRest.x + gripAtRest.width / 2, gripAtRest.y + gripAtRest.height / 2, { steps: 6 });
    await expect(second).not.toHaveAttribute("data-command-drop");
    await expect.poll(async () => (await second.boundingBox())!.y).toBeCloseTo(secondAtRest.y, 0);
    await dragAfter(second);
    await expect(second).toHaveAttribute("data-command-drop", "after");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(second).not.toHaveAttribute("data-command-drop");
    await expect(firstGrip).toHaveCSS("outline-style", "none");
    await expect(firstGrip).toHaveCSS("box-shadow", "none");
    await expect(firstGrip).toHaveCSS("cursor", "pointer");
    await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(firstAtRest.y, 0);
    await expect.poll(async () => (await second.boundingBox())!.y).toBeCloseTo(secondAtRest.y, 0);
    assert.equal(await page.evaluate(() => (window as Window & { __commandClosed?: boolean }).__commandClosed), false);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "false");
    await expect(secondTitle).toHaveAttribute("aria-pressed", "false");
    assert.deepEqual(await reorders(), []);
    await dragFrom(firstGrip);
    await dragAfter(second);
    await page.mouse.move(990, 800);
    await page.mouse.up();
    await expect(second).not.toHaveAttribute("data-command-drop");
    await expect(firstTitle).toHaveAttribute("aria-pressed", "false");
    await expect(secondTitle).toHaveAttribute("aria-pressed", "false");
    assert.deepEqual(await reorders(), []);
    await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(firstAtRest.y, 0);
    await expect.poll(async () => (await second.boundingBox())!.y).toBeCloseTo(secondAtRest.y, 0);
    await page.evaluate(() => { (window as Window & { __holdCommandSave?: boolean }).__holdCommandSave = true; });
    await dragFrom(firstGrip);
    await dragAfter(second);
    await page.mouse.up();
    await expect(firstGrip).toHaveAttribute("aria-disabled", "true");
    assert.deepEqual(await reorders(), [["first", "second", "after"]]);
    const landedFirstY = secondAtRest.y + secondAtRest.height - firstAtRest.height;
    await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(landedFirstY, 0);
    await expect.poll(async () => (await second.boundingBox())!.y).toBeCloseTo(firstAtRest.y, 0);
    await page.evaluate(() => {
      const fixture = window as Window & { __holdCommandSave?: boolean; __resumeCommandSave?: () => void };
      fixture.__holdCommandSave = false;
      fixture.__resumeCommandSave?.();
    });
    await expect(cardNames).toHaveText(["Second command", "First command"]);
    await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(landedFirstY, 0);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "false");
    await expect(secondTitle).toHaveAttribute("aria-pressed", "false");
    assert.deepEqual(await reorders(), [["first", "second", "after"]]);
    await firstGrip.press("ArrowUp");
    await expect(cardNames).toHaveText(["First command", "Second command"]);
    await expect(firstGrip).toBeFocused();
    assert.equal(await firstGrip.evaluate(grip => grip.matches(":focus-visible")), true);
    await expect(firstGrip).toHaveCSS("outline-style", "none");
    await expect(firstGrip).toHaveCSS("box-shadow", "none");
    await expect(gripIcon).toHaveCSS("stroke-width", "3px");
    await page.emulateMedia({ forcedColors: "active" });
    await expect(gripIcon).toHaveCSS("stroke-width", "3px");
    await expect(firstGrip).toHaveCSS("outline-style", "none");
    await page.emulateMedia({ forcedColors: "none" });
    await firstGrip.click();
    await expect(gripIcon).toHaveCSS("stroke-width", defaultStroke);
    await expect(firstGrip).toHaveCSS("outline-style", "none");
    await page.keyboard.press("ArrowDown");
    await expect(cardNames).toHaveText(["Second command", "First command"]);
    await expect(firstGrip).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(cardNames).toHaveText(["First command", "Second command"]);
    await expect(firstGrip).toBeFocused();
    const expectedReorders = [["first", "second", "after"], ["first", "second", "before"], ["first", "second", "after"], ["first", "second", "before"]];
    assert.deepEqual(await reorders(), expectedReorders);
    const initialBounds = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    await first.getByText("Synthetic test command", { exact: true }).click();
    await expect(firstTitle).toHaveAttribute("aria-pressed", "true");
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON())), initialBounds);
    await argument.fill("draft");
    await page.getByLabel("脱敏命令预览", { exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索命令" }).click();
    await expect(argument).toHaveValue("draft");

    const summary = await second.locator(".shell-command-summary").boundingBox();
    assert.ok(summary);
    await page.mouse.move(summary.x + 2, summary.y + summary.height / 2);
    await page.mouse.down();
    await page.mouse.move(summary.x + 100, summary.y + summary.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.match(await page.evaluate(() => getSelection()?.toString() ?? ""), /select/);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "true");

    const disabledBeforeEditing = await cards.locator("button").evaluateAll(buttons => buttons.map(button => button.hasAttribute("disabled")));
    await second.getByRole("button", { name: "编辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑命令", exact: true });
    await expect(editor.getByRole("form", { name: "命令编辑" })).toBeVisible();
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON())), initialBounds);
    assert.deepEqual(await cards.locator("button").evaluateAll(buttons => buttons.map(button => button.hasAttribute("disabled"))), disabledBeforeEditing);
    await cards.nth(1).locator("button").filter({ hasText: /^删除$/u }).dispatchEvent("click");
    await editor.getByText("参数与适用范围", { exact: true }).click();
    await editor.getByRole("textbox", { name: "适用主机分组", exact: true }).fill("scope1, ");
    await expect(editor.getByRole("textbox", { name: "适用主机分组", exact: true })).toHaveValue("scope1, ");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    assert.equal(await page.evaluate(() => (window as Window & { __commandClosed?: boolean }).__commandClosed), false);
    await expect(secondTitle).toHaveAttribute("aria-pressed", "false");
    await second.getByRole("button", { name: "编辑", exact: true }).click();
    await editor.getByRole("textbox", { name: "说明（可选）" }).fill("Edited fixture");
    await editor.getByRole("button", { name: "保存命令", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(second).toContainText("Edited fixture");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.commands.v1")!));
    assert.deepEqual(stored.commands.find((item: { id: string }) => item.id === "second").hostGroups, ["legacy,group"]);
    await firstTitle.click();
    await expect(firstTitle).toHaveAttribute("aria-pressed", "true");
    await second.getByRole("button", { name: "置顶", exact: true }).click();
    await expect(second.getByRole("button", { name: "取消置顶" })).toBeVisible();
    await dragFrom(secondGrip);
    await dragAfter(first);
    await expect(first).not.toHaveAttribute("data-command-drop");
    await page.mouse.up();
    assert.deepEqual(await reorders(), expectedReorders);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "true");
    await secondTitle.press("Space");
    await expect(secondTitle).toHaveAttribute("aria-pressed", "true");
    await expect(firstTitle).toHaveAttribute("aria-pressed", "false");
    const list = await page.getByLabel("已保存命令", { exact: true }).boundingBox();
    assert.ok(list);
    await page.mouse.click(list.x + list.width + 6, list.y + 6);
    await expect(secondTitle).toHaveAttribute("aria-pressed", "false");
    await firstTitle.press("Enter");
    await expect(argument).toHaveValue("");
    await argument.fill("discard on blank click");
    await broadcast.check();

    const body = await page.locator(".native-window-body").boundingBox();
    assert.ok(body);
    await page.mouse.click(body.x + body.width - 10, body.y + body.height - 10);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "false");
    await expect(fill).toHaveCount(0);
    await expect(execute).toHaveCount(0);
    await second.locator(".shell-command-summary").click();
    await expect(secondTitle).toHaveAttribute("aria-pressed", "true");
    await firstTitle.press("Enter");
    await expect(argument).toHaveValue("");
    await expect(broadcast).not.toBeChecked();
    await second.getByRole("button", { name: "删除", exact: true }).click();
    await expect(cards).toHaveCount(1);
    await expect(firstTitle).toHaveAttribute("aria-pressed", "true");
    const sent = () => page.evaluate(() => (window as Window & { __commandSends?: boolean[] }).__commandSends);
    assert.deepEqual(await sent(), []);
    await fill.click();
    await expect.poll(sent).toEqual([false]);
    await execute.click();
    await expect.poll(sent).toEqual([false, true]);

    await page.goto("http://localhost/command-library/?embedded");
    const embeddedLibrary = page.getByRole("dialog", { name: "Command library fixture" });
    await expect(firstGrip).toBeVisible();
    await dragFrom(firstGrip);
    await dragAfter(second);
    await expect(second).toHaveAttribute("data-command-drop", "after");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(embeddedLibrary).toBeVisible();
    await expect(second).not.toHaveAttribute("data-command-drop");
    await expect(firstGrip).toHaveCSS("outline-style", "none");
    await expect(cardNames).toHaveText(["First command", "Second command"]);
    await page.keyboard.press("Escape");
    await expect(embeddedLibrary).toBeHidden();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("native host group controls accept text and empty values with scoped selection options", () => {
  const { Combobox, SelectField } = protocol.nativeViewComponents;
  const encoder = createViewEncoder();
  const changes: Array<string | null> = [];
  const tree = encoder.encodeView({ tree: h(Fragment, null,
    h(Combobox, { label: "分组", value: "现有组", required: true, allowCustomValue: true, clearable: false, maxLength: 100,
      options: [{ value: "现有组", label: "现有组" }], onValueChange: (value: string | null) => changes.push(value) }),
    h(SelectField, { label: "文件主机", value: "host", scrollButtons: false,
      options: [{ value: "host", label: "文件主机" }], onValueChange: () => {} }),
  ) }).tree;
  const [groupId, selectId] = ids(tree);
  assert.match(JSON.stringify(tree), /"allowCustomValue":true,"clearable":false,"maxLength":100/u);
  assert.match(JSON.stringify(tree), /"scrollButtons":false/u);
  encoder.handlers.get(groupId)("自定义分组");
  encoder.handlers.get(groupId)(null);
  assert.deepEqual(changes, ["自定义分组", null]);
  assert.throws(() => encoder.handlers.get(groupId)(12), /不符合/);
  assert.throws(() => encoder.handlers.get(selectId)(null), /不符合/);
  assert.throws(() => encoder.encodeView({ tree: h(Button, { allowCustomValue: true } as any) }), /未登记属性/);
});

test("the native host proxy switch accepts only boolean changes", () => {
  const { Toggle } = protocol.nativeViewComponents;
  const encoder = createViewEncoder();
  const changes: boolean[] = [];
  const render = (disabled: boolean) => h(Toggle, { label: "使用本地代理", checked: false, disabled,
    onCheckedChange: (value: boolean) => changes.push(value) });
  const [handler] = ids(encoder.encodeView({ tree: render(false) }).tree);
  assert.equal(protocol.nativeElementType("Toggle"), Toggle);
  encoder.handlers.get(handler)(true);
  encoder.handlers.get(handler)(false);
  assert.deepEqual(changes, [true, false]);
  assert.throws(() => encoder.handlers.get(handler)("indeterminate"), /不符合/);
  encoder.encodeView({ tree: render(true) });
  assert.equal(encoder.handlers.has(handler), false);
});

test("settings layout keeps local navigation on the client and retires actions owned by the previous host", () => {
  const { SettingsCenter, SettingRow } = protocol.nativeViewComponents;
  const encoder = createViewEncoder();
  const saved: string[] = [];
  const view = (id: string) => encoder.encodeView({ tree: h(SettingsCenter, { value: "SSH 与主机" },
    h("div", { key: id }, h(SettingRow, { label: "主机默认编码" },
      h(Button, { onClick: () => saved.push(id) }, "保存主机默认编码")))) });
  const first = view("left");
  assert.equal(first.tree.type, "SettingsCenter");
  assert.equal(ids(first.tree).length, 1);
  const oldAction = ids(first.tree)[0];
  const second = view("right");
  assert.equal(encoder.handlers.has(oldAction), false);
  encoder.handlers.get(ids(second.tree)[0])();
  assert.deepEqual(saved, ["right"]);
});

test("a compact directory marker carries 20,000 primitive entries and exactly two capabilities", () => {
  const encoder = createViewEncoder();
  const entries = Array.from({ length: 20_000 }, (_, index) => ({ name: `${String(index).padStart(5, "0")}-${"x".repeat(232)}.bin`, kind: "file", size: index, modified: null, permissions: 420 }));
  const encoded = encoder.encodeView({ tree: h(protocol.nativeViewComponents.SftpDirectoryTable, {
    key: "job-a:/directory:request-a", entries, selectedNames: [entries[7].name], disabled: false,
    onToggleEntry: () => {}, onEnterEntry: () => {},
  }) });
  const table = encoded.tree as any;
  assert.equal(table.type, "SftpDirectoryTable");
  assert.equal(table.props.entries.length, 20_000);
  assert.equal(table.props.entries[19_999].name, entries[19_999].name);
  assert.deepEqual(Object.keys(table.props.entries[0]).sort(), ["kind", "modified", "name", "permissions", "size"]);
  assert.equal(ids(table).length, 2);
  assert.equal(encoder.handlers.size, 2);
  const wire = JSON.stringify(table);
  assert.equal(wire.match(/"\$native":"element"/gu)?.length, 1, "encoding does not expand directory rows into a JSX tree");
  assert.ok(Buffer.byteLength(wire) < 8 * 1024 * 1024);
});

test("compact directory capabilities stay stable within a directory and retire across identity or disabled state", () => {
  const encoder = createViewEncoder();
  const entries = [{ name: "folder", kind: "directory", size: null, modified: null, permissions: null }];
  let callback = "";
  const render = (key: string, selectedNames: string[], version: string, disabled = false) => h(protocol.nativeViewComponents.SftpDirectoryTable, {
    key, entries: entries.map(entry => ({ ...entry })), selectedNames, disabled,
    onToggleEntry: () => { callback = `toggle-${version}`; }, onEnterEntry: () => { callback = `enter-${version}`; },
  });
  const initial = ids(encoder.encodeView({ tree: render("directory-a", [], "old") }).tree);
  const next = ids(encoder.encodeView({ tree: render("directory-a", ["folder"], "latest") }).tree);
  assert.deepEqual(next, initial, "selection and fresh entry arrays cannot retire unrelated same-directory actions");
  encoder.handlers.get(initial[0])("folder", true);
  assert.equal(callback, "toggle-latest");
  encoder.handlers.get(initial[1])("folder");
  assert.equal(callback, "enter-latest");
  const changed = ids(encoder.encodeView({ tree: render("directory-b", [], "new-directory") }).tree);
  assert.equal(encoder.handlers.has(initial[0]), false);
  assert.equal(encoder.handlers.has(initial[1]), false);
  assert.equal(ids(encoder.encodeView({ tree: render("directory-b", [], "disabled", true) }).tree).length, 0);
  changed.forEach(id => assert.equal(encoder.handlers.has(id), false));
  const enabled = ids(encoder.encodeView({ tree: render("directory-b", [], "enabled") }).tree);
  assert.equal(ids(encoder.encodeView({ tree: h("div", { inert: true }, render("directory-b", [], "inert")) }).tree).length, 0);
  enabled.forEach(id => assert.equal(encoder.handlers.has(id), false));
  assert.equal(ids(encoder.encodeView({ tree: h("div", { loading: true }, render("directory-b", [], "loading")) }).tree).length, 0);
  encoder.reset();
  assert.equal(encoder.handlers.size, 0);
});

test("compact directory actions accept only closed primitive arguments and preserve the parent's target guard", () => {
  const encoder = createViewEncoder();
  const entries = [{ name: "folder", kind: "directory", size: null, modified: null, permissions: null }, { name: "file.bin", kind: "file", size: 3, modified: null, permissions: null }];
  const changes: unknown[] = [];
  const view = encoder.encodeView({ tree: h(protocol.nativeViewComponents.SftpDirectoryTable, {
    key: "job:/directory:request", entries, selectedNames: [], disabled: false,
    onToggleEntry(name: string, checked: boolean) { if (!entries.some(entry => entry.name === name)) throw new Error("invalid current target"); changes.push([name, checked]); },
    onEnterEntry(name: string) { if (!entries.some(entry => entry.name === name && ["directory", "symlink"].includes(entry.kind))) throw new Error("invalid current target"); changes.push(name); },
  }) });
  const [toggle, enter] = ids(view.tree).map(id => encoder.handlers.get(id));
  for (const args of [[{}, true], ["folder", "yes"], ["folder"], ["folder", true, "extra"]]) assert.throws(() => toggle(...args), /不符合/);
  for (const args of [[{}], ["folder", true], []]) assert.throws(() => enter(...args), /不符合/);
  assert.throws(() => toggle("missing", true), /invalid current target/);
  assert.throws(() => enter("file.bin"), /invalid current target/);
  assert.deepEqual(changes, []);
  toggle("file.bin", true); enter("folder");
  assert.deepEqual(changes, [["file.bin", true], "folder"]);
  assert.throws(() => encoder.encodeView({ tree: h(Button, { onToggleEntry: () => {} } as any, "unsupported") }), /未登记属性/);
});

test("compact directory data rejects extra fields executable props and invalid primitive values", () => {
  const encoder = createViewEncoder();
  const entry = { name: "unknown-kind", kind: "socket", size: null, modified: null, permissions: null };
  const render = (extra: Record<string, unknown>) => h(protocol.nativeViewComponents.SftpDirectoryTable, {
    key: "directory", entries: [entry], selectedNames: [], disabled: false, onToggleEntry() {}, onEnterEntry() {}, ...extra,
  });
  assert.equal((encoder.encodeView({ tree: render({}) }).tree as any).props.entries[0].kind, "socket");
  assert.throws(() => encoder.encodeView({ tree: render({ entries: [{ ...entry, hiddenCallback() {} }] }) }), /条目无效/);
  assert.throws(() => encoder.encodeView({ tree: render({ entries: [{ ...entry, size: Number.NaN }] }) }), /数字无效/);
  assert.throws(() => encoder.encodeView({ tree: render({ selectedNames: [{}] }) }), /资料无效/);
  assert.throws(() => encoder.encodeView({ tree: render({ onToggleEntry: "execute" }) }), /操作无效/);
  assert.throws(() => encoder.encodeView({ tree: render({ runtime: { invoke: "sftp_action" } }) }), /未登记属性/);
});

test("real React compact directory rows select enter and use the latest native callback context", { timeout: 30_000 }, async () => {
  const { chromium } = await import("@playwright/test");
  const bundle = await build({
    stdin: {
      resolveDir: project, sourcefile: "compact-directory-fixture.tsx", loader: "tsx", contents: `
        import React, {useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {SftpDirectoryTable} from './src/SftpDirectoryTable';
        import {NativeWindowSurface} from './src/native-window-client';
        import {createViewEncoder, encodeNativeEventArgs, decodeNativeEventArgs} from './src/native-view-protocol';
        const encoder=createViewEncoder(), q=window.__compactDirectory={events:[],transports:[]};
        const base=[{name:'folder',kind:'directory',size:null,modified:null,permissions:493},{name:'file.bin',kind:'file',size:7,modified:1700000000,permissions:420}];
        function App(){
          const [selection,setSelection]=useState([]), [version,setVersion]=useState(0), [directory,setDirectory]=useState('directory-a');
          const [disabled,setDisabled]=useState(false), [blocked,setBlocked]=useState(false), [leaseOverride,setLeaseOverride]=useState(null);
          q.advance=()=>setVersion(value=>value+1);
          q.nextLease=()=>{encoder.reset();setLeaseOverride('directory-a-reopened');};
          q.nextDirectory=()=>{setSelection([]);setLeaseOverride(null);setDirectory('directory-b');};
          q.disable=setDisabled;q.block=setBlocked;
          const entries=base.map(entry=>({...entry}));
          const current=name=>entries.find(entry=>entry.name===name);
          const tree=<SftpDirectoryTable key={directory} entries={entries} selectedNames={selection} disabled={disabled}
            onToggleEntry={(name,checked)=>{if(disabled||!current(name)||typeof checked!=='boolean')throw Error('invalid current target');q.events.push({type:'toggle',name,checked,version,directory});setSelection(names=>checked?[...new Set([...names,name])]:names.filter(value=>value!==name));}}
            onEnterEntry={name=>{if(disabled||!['directory','symlink'].includes(current(name)?.kind))throw Error('invalid current target');q.events.push({type:'enter',name,version,directory});}}/>;
          const encoded=encoder.encodeView({tree});
          q.capabilities={toggle:encoded.tree.props.onToggleEntry?.id,enter:encoded.tree.props.onEnterEntry?.id};
          q.hasCapability=id=>encoder.handlers.has(id);
          return <NativeWindowSurface view={{kind:'sftp',lease:leaseOverride??directory,title:'Compact directory',tree:encoded.tree,description:null,footer:null,modal:false,blocked}}
            revision={version+1} send={async(id,args,options)=>{if(blocked)throw Error('blocked');q.transports.push({version,lease:options?.lease,id});const action=encoder.handlers.get(id);if(!action)throw Error('retired capability');return action(...decodeNativeEventArgs(encodeNativeEventArgs(args)));}} onClose={()=>{}}/>;
        }
        createRoot(document.getElementById('root')).render(<App/>);
      `,
    },
    bundle: true, platform: "browser", format: "esm", write: false, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"development"' },
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://localhost/**", route => route.fulfill(route.request().url().endsWith("fixture.js")
    ? { contentType: "text/javascript", body: bundle.outputFiles[0].text }
    : { contentType: "text/html", body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' }));
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  try {
    await page.goto("http://localhost/__compact_directory__/");
    const file = page.getByRole("checkbox", { name: "选择 file.bin", exact: true });
    const folder = page.getByRole("button", { name: "folder/", exact: true });
    await file.waitFor();
    await file.check();
    await settle();
    assert.equal(await file.isChecked(), true);
    const first = await page.evaluate(() => ({ events: (window as any).__compactDirectory.events, capabilities: (window as any).__compactDirectory.capabilities }));
    assert.deepEqual(first.events, [{ type: "toggle", name: "file.bin", checked: true, version: 0, directory: "directory-a" }]);
    await folder.evaluate(node => { (window as any).__compactDirectory.folderNode = node; });
    await page.evaluate(() => (window as any).__compactDirectory.advance());
    await settle();
    assert.equal(await folder.evaluate(node => node === (window as any).__compactDirectory.folderNode), true);
    assert.deepEqual(await page.evaluate(() => (window as any).__compactDirectory.capabilities), first.capabilities);
    await page.evaluate(() => (window as any).__compactDirectory.nextLease());
    await settle();
    assert.equal(await folder.evaluate(node => node === (window as any).__compactDirectory.folderNode), true, "same-directory native refresh keeps the existing row DOM");
    const reopened = await page.evaluate(() => (window as any).__compactDirectory.capabilities);
    assert.notEqual(reopened.enter, first.capabilities.enter);
    await file.uncheck();
    await folder.click();
    await settle();
    const latest = await page.evaluate(() => ({ events: (window as any).__compactDirectory.events, transports: (window as any).__compactDirectory.transports }));
    assert.deepEqual(latest.events.slice(-2), [
      { type: "toggle", name: "file.bin", checked: false, version: 1, directory: "directory-a" },
      { type: "enter", name: "folder", version: 1, directory: "directory-a" },
    ]);
    assert.ok(latest.transports.slice(-2).every((value: any) => value.version === 1 && value.lease === "directory-a-reopened"));
    await page.evaluate(() => (window as any).__compactDirectory.block(true));
    await settle();
    assert.equal(await file.isDisabled(), true);
    assert.equal(await folder.isDisabled(), true);
    await page.evaluate(() => { (window as any).__compactDirectory.block(false); (window as any).__compactDirectory.disable(true); });
    await settle();
    assert.equal(await file.isDisabled(), true);
    assert.equal(await page.evaluate(id => (window as any).__compactDirectory.hasCapability(id), reopened.enter), false);
    await page.evaluate(() => { (window as any).__compactDirectory.disable(false); (window as any).__compactDirectory.nextDirectory(); });
    await settle();
    await folder.click();
    await settle();
    const final = await page.evaluate(() => ({ events: (window as any).__compactDirectory.events, transports: (window as any).__compactDirectory.transports }));
    assert.deepEqual(final.events.at(-1), { type: "enter", name: "folder", version: 1, directory: "directory-b" });
    assert.equal(final.transports.at(-1).lease, "directory-b");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("actual SuKit triggers and transient portals follow native surface interaction and lease lifetimes", {timeout:30_000}, async()=>{
  const {build}=await import("esbuild"),{chromium}=await import("@playwright/test");
  const bundle=await build({stdin:{resolveDir:project,sourcefile:"native-transient-fixture.tsx",loader:"tsx",contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {Button,TextField,SelectField,DropdownMenu,Tooltip,TooltipProvider,Collapsible} from '@sukit/primitives';
    import {NativeWindowSurface} from './src/native-window-client';import {createViewEncoder,encodeNativeEventArgs,decodeNativeEventArgs} from './src/native-view-protocol';
    const encoder=createViewEncoder(),q=window.__nativeTransient={events:[],closeCount:0};const controlled=new URL(location.href).searchParams.has('controlled');
    function App(){const[blocked,setBlocked]=useState(false),[lease,setLease]=useState('lease-a'),[value,setValue]=useState('one'),[draft,setDraft]=useState('kept draft'),[menuOpen,setMenuOpen]=useState(true),[shown,setShown]=useState(true);
      q.block=next=>flushSync(()=>setBlocked(next));q.nextLease=()=>{encoder.reset();flushSync(()=>setLease('lease-'+Math.random()));};q.hide=()=>flushSync(()=>setShown(false));q.show=()=>flushSync(()=>setShown(true));q.lease=lease;q.menuRequested=menuOpen;
      const menu=<DropdownMenu trigger={<Button>{controlled?'Controlled actions':'Native actions'}</Button>} {...(controlled?{open:menuOpen,onOpenChange:setMenuOpen}:{})} items={[{id:'run',label:'Run action',onSelect:()=>q.events.push({type:'menu',lease})}]}/>;
      const tree=controlled?menu:<div><SelectField label="Native choice" value={value} onValueChange={next=>{q.events.push({type:'select',lease,value:next});setValue(next);}} options={[{value:'one',label:'One'},{value:'two',label:'Two'}]}/>{menu}<Tooltip content="Native tooltip"><Button>Native hint</Button></Tooltip><Collapsible title="Ordinary section"><TextField label="Kept draft" value={draft} onChange={event=>setDraft(event.target.value)}/><details id="persistent-details"><summary>Inline details</summary><p>Retained expanded content</p></details><div data-scroll-probe="true" style={{height:80,overflow:'auto'}}>{Array.from({length:40},(_,index)=><p key={index}>Persistent row {index}</p>)}</div></Collapsible></div>;
      const encoded=encoder.encodeView({tree});return <TooltipProvider delayDuration={0}><div hidden={!shown}><NativeWindowSurface view={{kind:'host',lease,title:'Native transient contract',tree:encoded.tree,description:null,footer:null,modal:true,blocked}} revision={1} send={async(id,args)=>encoder.handlers.get(id)?.(...decodeNativeEventArgs(encodeNativeEventArgs(args)))} onClose={()=>q.closeCount++}/></div></TooltipProvider>;
    }createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,platform:"browser",format:"esm",write:false,loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"development"'}});
  const browser=await chromium.launch({headless:true}),context=await browser.newContext(),page=await context.newPage();
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));const evidence:Record<string,unknown>={scope:"Actual installed SuKit and actual native decoder/surface in isolated Chromium; not native IPC or OS focus evidence"};
  await page.route("http://localhost/**",route=>route.fulfill(route.request().url().endsWith("fixture.js")?{contentType:"text/javascript",body:bundle.outputFiles[0].text}:{contentType:"text/html",body:'<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'}));
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  try{
    await page.goto("http://localhost/__native_transient__/");
    const trigger=page.getByRole("button",{name:"Native actions",exact:true});await trigger.waitFor();assert.equal(await trigger.getAttribute("aria-haspopup"),"menu");
    await trigger.click();await page.getByRole("menuitem",{name:"Run action",exact:true}).click();await settle();assert.equal(await page.evaluate(()=>(window as any).__nativeTransient.events.filter((event:any)=>event.type==='menu').length),1);
    await trigger.focus();await page.keyboard.press("ArrowDown");await page.getByRole("menuitem",{name:"Run action",exact:true}).waitFor();await page.keyboard.press("Escape");await settle();
    const escapeFocus=await trigger.evaluate(element=>document.activeElement===element);evidence.escapeFocus=escapeFocus;
    evidence.activeAfterEscape=await page.evaluate(()=>({tag:document.activeElement?.tagName,label:document.activeElement?.getAttribute('aria-label'),text:document.activeElement?.textContent?.slice(0,80)}));
    assert.equal(escapeFocus,true,"Escape must return keyboard focus to the actual native menu trigger");
    await page.keyboard.press("Tab");await page.locator('.sk-tooltip[data-state="instant-open"],.sk-tooltip[data-state="delayed-open"]').waitFor();await page.keyboard.press("Escape");await settle();assert.equal(await page.evaluate(()=>(window as any).__nativeTransient.closeCount),0);
    await page.getByRole("button",{name:"Native hint",exact:true}).hover();await page.locator('.sk-tooltip[data-state="instant-open"],.sk-tooltip[data-state="delayed-open"]').waitFor();await page.mouse.move(1,1);await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"Ordinary section",exact:true}).click();const draft=page.getByRole("textbox",{name:"Kept draft",exact:true});await draft.fill("unsaved ordinary draft");await draft.evaluate(element=>(window as any).__nativeTransient.draftNode=element);
    await page.getByText("Inline details",{exact:true}).click();await page.locator('[data-scroll-probe]').evaluate(node=>{node.scrollTop=135;(window as any).__nativeTransient.scrollNode=node;});
    const select=page.getByRole("combobox",{name:"Native choice",exact:true});await select.click();await page.getByRole("option",{name:"Two",exact:true}).waitFor();await page.evaluate(()=>(window as any).__nativeTransient.block(true));await settle();assert.equal(await page.locator('.sk-select-content[data-state="open"]').count(),0);
    await page.evaluate(()=>(window as any).__nativeTransient.block(false));await settle();assert.equal(await page.locator('.sk-select-content[data-state="open"]').count(),0);assert.equal(await draft.inputValue(),"unsaved ordinary draft");assert.equal(await draft.evaluate(element=>element===(window as any).__nativeTransient.draftNode),true,"same-lease blocking must not remount ordinary Collapsible or its draft field");
    await select.click();await page.getByRole("option",{name:"Two",exact:true}).waitFor();const previousLease=await page.evaluate(()=>(window as any).__nativeTransient.lease);await page.evaluate(()=>(window as any).__nativeTransient.nextLease());await settle();assert.equal(await page.locator('.sk-select-content[data-state="open"]').count(),0);
    assert.equal(await draft.inputValue(),"unsaved ordinary draft");assert.equal(await page.locator('#persistent-details').evaluate((node:HTMLDetailsElement)=>node.open),true);assert.deepEqual(await page.locator('[data-scroll-probe]').evaluate(node=>({same:node===(window as any).__nativeTransient.scrollNode,top:node.scrollTop})),{same:true,top:135});
    await page.evaluate(()=>(window as any).__nativeTransient.hide());await settle();await page.evaluate(()=>(window as any).__nativeTransient.show());await settle();assert.equal(await draft.inputValue(),"unsaved ordinary draft");assert.equal(await page.locator('#persistent-details').evaluate((node:HTMLDetailsElement)=>node.open),true);assert.deepEqual(await page.locator('[data-scroll-probe]').evaluate(node=>({same:node===(window as any).__nativeTransient.scrollNode,top:node.scrollTop})),{same:true,top:135});evidence.persistentStatePreserved=true;
    await select.click();await page.getByRole("option",{name:"Two",exact:true}).click();await settle();const selected=await page.evaluate(()=>(window as any).__nativeTransient.events.filter((event:any)=>event.type==='select'));assert.equal(selected.length,1);assert.notEqual(selected[0].lease,previousLease);
    await page.goto("http://localhost/__native_transient__/?controlled=1");await page.getByRole("menuitem",{name:"Run action",exact:true}).waitFor();await page.evaluate(()=>(window as any).__nativeTransient.block(true));await settle();assert.equal(await page.locator('[data-sk-menu-content][data-state="open"]').count(),0);await page.evaluate(()=>(window as any).__nativeTransient.block(false));await settle();assert.equal(await page.locator('[data-sk-menu-content][data-state="open"]').count(),0);assert.equal(await page.evaluate(()=>(window as any).__nativeTransient.menuRequested),true);
    await page.evaluate(()=>(window as any).__nativeTransient.nextLease());await settle();assert.equal(await page.locator('[data-sk-menu-content][data-state="open"]').count(),0);await page.getByRole("button",{name:"Controlled actions",exact:true}).click();await page.getByRole("menuitem",{name:"Run action",exact:true}).waitFor();evidence.controlledRequiresNewIntent=true;assert.deepEqual(errors,[]);evidence.errors=errors;
  }catch(error){evidence.failure=String((error as Error).stack??error);await page.screenshot({path:join(output,"transient-failure.png")}).catch(()=>undefined);throw error;}
  finally{await writeFile(join(output,"transient-result.json"),JSON.stringify(evidence,null,2));await browser.close();}
});

test("disabled, loading and inert controls retire capabilities, including disabled form submit", () => {
  const encoder = createViewEncoder();
  const active = encoder.encodeView({ tree: h("form", { id: "save", onSubmit: () => {} }, h("fieldset", null, h(TextField, { label: "名称", onChange: () => {} }))), footer: h(Button, { type: "submit", form: "save", onClick: () => {} }, "保存") });
  assert.equal(ids(active.tree).length, 2);
  assert.equal(ids(active.footer).length, 1);
  const disabled = encoder.encodeView({ tree: h("form", { id: "save", onSubmit: () => {} }, h("fieldset", { disabled: true }, h(TextField, { label: "名称", onChange: () => {} }))), footer: h(Button, { type: "submit", form: "save", loading: true, onClick: () => {} }, "保存") });
  assert.equal(ids(disabled.tree).length, 0);
  assert.equal(ids(disabled.footer).length, 0);
  assert.equal(encoder.handlers.size, 0);
  assert.equal(ids(encoder.encodeView({ tree: h("div", { inert: true }, h(Button, { onClick: () => {} }, "执行")) }).tree).length, 0);
});

test("nested menu callbacks are scoped to item identity and disabled items have no capability", () => {
  const encoder = createViewEncoder();
  const one = encoder.encodeView({ tree: h(protocol.nativeViewComponents.DropdownMenu, { trigger: h(Button, null, "工具"), items: [{ id: "first", label: "第一项", onSelect: () => {} }, { id: "second", label: "第二项", disabled: true, onSelect: () => {} }] }) });
  assert.equal(ids(one.tree).length, 1);
  const old = ids(one.tree)[0];
  encoder.encodeView({ tree: h(protocol.nativeViewComponents.DropdownMenu, { trigger: h(Button, null, "工具"), items: [{ id: "replacement", label: "替换项", onSelect: () => {} }] }) });
  assert.equal(encoder.handlers.has(old), false);
});

test("native maintenance preview preserves paginated ordered-list numbering", () => {
  const encoder = createViewEncoder();
  const view = encoder.encodeView({ tree: h("ol", { start: 65 }, h("li", null, "精确路径")) });
  const list = view.tree as { type: string; props: { start: number } };
  assert.equal(list.type, "ol");
  assert.equal(list.props.start, 65);
  for (const start of ["65", 1.5, Number.NaN, {}, () => 65]) {
    assert.throws(() => encoder.encodeView({ tree: h("ol", { start } as any) }), /起始序号无效/);
  }
  assert.throws(() => encoder.encodeView({ tree: h("div", { start: 65 }) }), /起始序号无效/);
});

test("unknown components and executable props fail closed without invoking component functions", () => {
  const encoder = createViewEncoder(); let invoked = false;
  function Unknown() { invoked = true; return h("div", null, "hidden"); }
  assert.throws(() => encoder.encodeView({ tree: h(Unknown) }), /未登记/);
  assert.equal(invoked, false);
  assert.throws(() => encoder.encodeView({ tree: h("div", { dangerouslySetInnerHTML: { __html: "secret" } }) }), /不支持/);
  assert.throws(() => encoder.encodeView({ tree: h("div", { arbitraryCallback: () => {} }) }), /未登记属性/);
  assert.throws(() => encoder.encodeView({ tree: h("div", { runtime: { command: "ssh_connect" } }) }), /未登记属性/);
  assert.throws(() => encoder.encodeView({ tree: h("script", null, "run()") }), /未登记/);
  assert.doesNotThrow(() => encoder.encodeView({ tree: h("table", null, h("thead", null, h("tr", null, h("th", { scope: "col", colSpan: 2, rowSpan: 1 }, "监控指标")))) }));
});

test("event transport includes only the originating field and restores narrow React event behavior", () => {
  const values = encodeNativeEventArgs([{ target: { value: "中文😀", checked: true, unrelatedSecret: "never transfer" }, key: "Enter", ctrlKey: true, nativeEvent: { isComposing: false }, preventDefault() {}, browser: globalThis }]);
  assert.equal(JSON.stringify(values).includes("never transfer"), false);
  assert.equal(JSON.stringify(values).includes("browser"), false);
  const event = decodeNativeEventArgs(values)[0];
  assert.equal(event.target.value, "中文😀"); assert.equal(event.currentTarget, event.target);
  event.preventDefault(); assert.equal(event.defaultPrevented, true);
  assert.throws(() => decodeNativeEventArgs([{ $native: "event", target: { value: "x", arbitrary: "bad" } }]), /目标无效/);
  assert.throws(() => decodeNativeEventArgs([{ $native: "event", target: { value: {}, checked: true } }]), /目标无效/);
  assert.throws(() => decodeNativeEventArgs([{ $native: "event", target: { value: "x" }, ctrlKey: {} }]), /参数无效/);
  assert.equal(decodeNativeEventArgs([{ $native: "event", target: { value: "x", selectionStart: null, selectionEnd: 1 } }])[0].target.selectionStart, null);
  assert.throws(() => decodeNativeEventArgs(JSON.parse('[{"__proto__":{"bad":true}}]')), /参数无效/);
});

test("authentication snapshot carries only prompt and submit capabilities, and rotating prompt retires submit", () => {
  const encoder = createViewEncoder();
  const first = encoder.encodeView({ tree: h(NativeAuthentication, { promptId: "prompt-1", promptText: "Password:", onRespond: () => {}, onCancel: () => {} }) });
  assert.equal(ids(first.tree).length, 2);
  assert.equal(JSON.stringify(first.tree).includes("onChange"), false);
  const prior = ids(first.tree);
  encoder.encodeView({ tree: h(NativeAuthentication, { promptId: "prompt-2", promptText: "Next:", onRespond: () => {}, onCancel: () => {} }) });
  prior.forEach(id => assert.equal(encoder.handlers.has(id), false));
  const pending = encoder.encodeView({ tree: h(NativeAuthentication, { promptId: "prompt-2", promptText: "Next:", submitting: true, onRespond: () => {}, onCancel: () => {} }) });
  assert.equal(ids(pending.tree).length, 1);
  assert.equal((pending.tree as { props: Record<string, unknown> }).props.onRespond, null);
  assert.equal((pending.tree as { props: Record<string, unknown> }).props.onCancel.$native, "handler");
  const remembered: string[] = [];
  const password = { scope: "shared", promptId: "password", promptText: "Password:",
    onRespond: () => {}, onCancel: () => {}, onRememberAndRespond: (response: string) => remembered.push(response) };
  const eligible = encoder.encodeView({ tree: h(NativeAuthentication, password) });
  const rememberHandler = eligible.tree.props.onRememberAndRespond;
  assert.equal(ids(eligible.tree).length, 3);
  assert.throws(() => encoder.handlers.get(rememberHandler.id)("invalid\nresponse"), /窗口事件参数/);
  assert.throws(() => encoder.handlers.get(rememberHandler.id)("synthetic", true), /窗口事件参数/);
  encoder.handlers.get(rememberHandler.id)("synthetic");
  assert.deepEqual(remembered, ["synthetic"]);
  encoder.encodeView({ tree: h(NativeAuthentication, { ...password, submitting: true }) });
  assert.equal(encoder.handlers.has(rememberHandler.id), false);
  assert.throws(() => encoder.encodeView({ tree: h(NativeAuthentication, { ...password, scope: undefined }) }), /共享认证上下文/);
});

test("maintenance cancellation is a zero-argument capability retired with its job", () => {
  const encoder = createViewEncoder();
  const marker = protocol.nativeViewComponents.NativeSftpMaintenanceCancel;
  let cancelled = "";
  const first = encoder.encodeView({ tree: h(marker, { key: "job-a", onCancel: () => { cancelled = "job-a"; } }) });
  const oldId = ids(first.tree)[0];
  assert.equal(encoder.cancelHandlers.has(oldId), true);
  assert.throws(() => encoder.handlers.get(oldId)("job-b"), /不符合/);
  encoder.handlers.get(oldId)();
  assert.equal(cancelled, "job-a");
  const next = encoder.encodeView({ tree: h(marker, { key: "job-b", onCancel: () => { cancelled = "job-b"; } }) });
  assert.equal(encoder.handlers.has(oldId), false);
  assert.equal(encoder.cancelHandlers.has(oldId), false);
  assert.equal(encoder.cancelHandlers.has(ids(next.tree)[0]), true);
  assert.throws(() => encoder.encodeView({ tree: h(marker, { onCancel() {}, onClick() {} } as any) }), /取消操作无效/);
  const blocked = encoder.encodeView({ tree: h("div", { inert: true }, h(marker, { key: "job-b", onCancel() {} })) });
  assert.equal(ids(blocked.tree).length, 0);
  assert.equal(encoder.cancelHandlers.size, 0);
});

test("typed maintenance actions expose only their captured zero-argument operation", () => {
  const encoder = createViewEncoder();
  const marker = protocol.nativeViewComponents.NativeSftpMaintenanceAction;
  const action = { action: "execute", jobId: "job-a", planId: "plan-a", disabled: false, onExecute: async () => {} };
  const first = encoder.encodeView({ tree: h(marker, action) });
  const id = ids(first.tree)[0];
  assert.equal(encoder.maintenanceActionHandlers.has(id), true);
  assert.throws(() => encoder.handlers.get(id)({ jobId: "job-b" }), /不符合/);
  encoder.encodeView({ tree: h(marker, { ...action, planId: "plan-b" }) });
  assert.equal(encoder.handlers.has(id), false);
  assert.equal(encoder.maintenanceActionHandlers.has(id), false);
  for (const changed of [{ action: "save" }, { jobId: "" }, { planId: undefined }, { disabled: "no" }, { onClick() {} }]) {
    assert.throws(() => encoder.encodeView({ tree: h(marker, { ...action, ...changed }) }), /维护执行操作无效/);
  }
  assert.throws(() => encoder.encodeView({ tree: h(marker, { ...action, action: "planMirror" }) }), /维护执行操作无效/);
  const disabled = encoder.encodeView({ tree: h(marker, { action: "planMirror", jobId: "", disabled: true, onExecute: async () => {} }) });
  assert.equal(ids(disabled.tree).length, 0);
  assert.equal(encoder.maintenanceActionHandlers.size, 0);
});

test("valid capabilities still reject payloads outside their specific event schema before calling main", () => {
  const encoder = createViewEncoder(); let calls = 0;
  const view = encoder.encodeView({ tree: h("div", null,
    h(protocol.nativeViewComponents.SelectField, { label: "排序", value: "name", options: [], onValueChange: () => { calls++; } }),
    h(protocol.nativeViewComponents.Checkbox, { label: "确认", onCheckedChange: () => { calls++; } }),
    h("form", { onSubmit: () => { calls++; } }),
    h(NativeAuthentication, { promptId: "auth", promptText: "Password:", onRespond: () => { calls++; }, onCancel: () => { calls++; } })) });
  const [select, check, submit, respond, cancel] = ids(view.tree).map(id => encoder.handlers.get(id));
  for (const payload of [{}, [], 17, null]) assert.throws(() => select(payload), /不符合/);
  assert.throws(() => check({}), /不符合/);
  assert.throws(() => submit({}), /不符合/);
  for (const payload of [{}, "x\ny", "x\0y", "😀".repeat(256)]) assert.throws(() => respond(payload), /不符合/);
  assert.throws(() => cancel("different-job"), /不符合/);
  assert.equal(calls, 0);
  select("name"); check(true); submit(); respond("synthetic"); cancel();
  assert.equal(calls, 5);
  const text = encoder.encodeView({ tree: h(TextField, { label: "名称", onChange: () => { calls++; } }) });
  const change = encoder.handlers.get(ids(text.tree)[0]);
  assert.throws(() => change(decodeNativeEventArgs([{ $native: "event", target: { checked: true } }])[0]), /不符合/);
  assert.equal(calls, 5);
});

// These are contract tests of the real client state machine with a transport
// adapter. They do not claim to exercise Tauri/Windows native IPC or windows.
const themeSource = (await readFile(join(project, "src", "WindowTheme.tsx"), "utf8"))
  .replaceAll('from "@sukit/primitives"', 'from "./sukit-primitives.mjs"');
await writeFile(join(output, "window-theme.mjs"), ts.transpileModule(themeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText);
const payloadSource = await readFile(join(project, "src", "native-window-payload.ts"), "utf8");
await writeFile(join(output, "native-window-payload.mjs"), ts.transpileModule(payloadSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { encodeNativeWindowPayload } = await import(pathToFileURL(join(output, "native-window-payload.mjs")).href);
const clientSource = (await readFile(join(project, "src", "native-window-client.tsx"), "utf8"))
  .replace(/^import\s+"[^"\n]+\.css";?\s*$/gm, "")
  .replaceAll('from "@sukit/primitives"', 'from "./sukit-primitives.mjs"')
  .replace('from "./WindowTheme"', 'from "./window-theme.mjs"')
  .replace('from "./native-view-protocol"', 'from "./protocol.mjs"')
  .replace('from "./native-window-payload"', 'from "./native-window-payload.mjs"');
await writeFile(join(output, "client.mjs"), ts.transpileModule(clientSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText);
const { NativeWindowBridge, NativeWindowSurface } = await import(pathToFileURL(join(output, "client.mjs")).href);

test("all native window surfaces omit a duplicate content-header close control", () => {
  assert.equal(nativeWindowKinds.length, 31);
  for (const kind of nativeWindowKinds) {
    const markup = renderToStaticMarkup(h(NativeWindowSurface, {
      view: { kind, lease: `surface-${kind}`, title: `${kind} title`, description: "Window description", tree: "Window body", footer: null, modal: true, blocked: false },
      revision: 1, send: async () => undefined, onClose() {},
    }));
    const header = markup.match(/<header\b[^>]*>(.*?)<\/header>/u)?.[1];
    assert.ok(header, `${kind} keeps its window description`);
    assert.match(header, /Window description/u);
    assert.doesNotMatch(header, /<button\b|关闭窗口/u, `${kind} uses the native title-bar close control`);
    if (kind === "host" || kind === "host-support" || kind === "sftp-properties") {
      assert.ok(markup.includes(`aria-label="${kind} title"`));
      assert.doesNotMatch(header, /<h1\b/u, `${kind} takes its visible title from the system caption`);
    }
  }
});

test("the native maintenance buttons dispatch closed start and urgent cancel capabilities", { timeout: 30_000 }, async () => {
  const { chromium } = await import("@playwright/test");
  const bundle = await build({
    stdin: { resolveDir: project, sourcefile: "maintenance-cancel-fixture.tsx", loader: "tsx", contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {NativeWindowSurface} from './src/native-window-client';
      import {createViewEncoder, NativeSftpMaintenanceCancel, NativeSftpMaintenanceAction} from './src/native-view-protocol';
      window.__maintenanceCancels=[];
      const encoded=createViewEncoder().encodeView({tree:<div><NativeSftpMaintenanceCancel key="job-a" onCancel={()=>{}}/><NativeSftpMaintenanceAction action="execute" jobId="job-a" planId="plan-a" disabled={false} onExecute={async()=>{}}/></div>});
      createRoot(document.getElementById('root')).render(<NativeWindowSurface
        view={{kind:'sftp-maintenance',lease:'job-a-lease',title:'Maintenance cancel',tree:encoded.tree,footer:null,modal:true,blocked:false,busy:true}}
        revision={1} send={async(id,args,options)=>{window.__maintenanceCancels.push({id,args,options});return {};}} onClose={()=>{}}/>);
    ` },
    bundle: true, platform: "browser", format: "esm", write: false, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"development"' },
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await page.route("http://localhost/**", route => route.fulfill(route.request().url().endsWith("fixture.js")
      ? { contentType: "text/javascript", body: bundle.outputFiles[0].text }
      : { contentType: "text/html", body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' }));
    await page.goto("http://localhost/maintenance-cancel/");
    await page.getByRole("button", { name: "取消后续维护操作", exact: true }).click();
    await page.getByRole("button", { name: "确认执行已预览计划", exact: true }).click();
    const calls = await page.evaluate(() => (window as any).__maintenanceCancels);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args, []);
    assert.deepEqual(calls[0].options, { urgent: true, lease: "job-a-lease" });
    assert.deepEqual(calls[1].args, []);
    assert.deepEqual(calls[1].options, { urgent: false, lease: "job-a-lease" });
  } finally {
    await browser.close();
  }
});
const tick = async () => { for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve)); };
async function until(predicate: () => boolean, message: string) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 3000) throw new Error(message);
    await tick();
  }
}
const clientFixture = async (kind = "host") => {
  const listeners = new Map<string, (value: { payload: unknown }) => void>();
  let session = { ownerEpoch: 1, clientEpoch: 0, windowId: `app-${kind}` }, sequence = 0, attachCount = 0;
  const requests: { args: any; resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  const readyCalls: any[] = [];
  const notifications: { target: string; event: string; payload: any }[] = [];
  let readyGate: Promise<void> | null = null;
  const bridge = new NativeWindowBridge({
    async listen(name: string, callback: (value: { payload: unknown }) => void) { listeners.set(name, callback); return () => listeners.delete(name); },
    async invoke(name: string, args: unknown) {
      if (name === "native_window_attach") { attachCount++; session = { ...session, clientEpoch: session.clientEpoch + 1 }; sequence = 0; return { ...session }; }
      if (name === "native_window_client_ready") { readyCalls.push(args); if (readyGate) await readyGate; return undefined; }
      if (name === "native_window_request") return await new Promise((resolve, reject) => requests.push({ args, resolve, reject }));
      if (name === "native_window_flush_ack") { notifications.push({ target: "main", event: "native-window-flushed", payload: { session: (args as any).expected, nonce: (args as any).nonce, lease: (args as any).lease, ...((args as any).error ? { error: (args as any).error } : {}) } }); return; }
      if (name === "native_window_prepare_reload") { notifications.push({ target: "native", event: "reload-prepared", payload: args }); return; }
      throw new Error(`Unexpected contract command ${name}`);
    },
  });
  const frame = (revision: number, lease = "lease-1") => ({ type: "view", revision, view: { kind, lease, title: "测试表单", tree: null, footer: null, modal: true, blocked: false } });
  const publish = async (value: unknown, expectedSession = session, packetSequence = ++sequence, display = true) => {
    listeners.get("native-window-snapshot")?.({ payload: { session: { ...expectedSession }, sequence: packetSequence, frame: value } }); await tick();
    const state = bridge.getSnapshot();
    if (display && state.view && ["view", "commit"].includes((value as { type: string }).type)) { await bridge.ackDisplayed(state.view.lease, state.revision); await tick(); }
  };
  await bridge.connect(); await publish(frame(1));
  return { bridge, requests, readyCalls, notifications, publish, frame, async prepare(lease: string, expectedSession = session) { listeners.get("native-window-preparing")?.({ payload: { session: { ...expectedSession }, lease } }); await tick(); }, holdReady() { let release!: () => void; readyGate = new Promise<void>(resolve => { release = resolve; }); return () => { readyGate = null; release(); }; }, closeIntent(lease: string) { listeners.get("native-window-close-intent")?.({ payload: { lease } }); }, flushIntent(lease: string, expectedSession = session) { listeners.get("native-window-flush")?.({ payload: { nonce: "flush-test", lease, session: expectedSession } }); }, get attachCount() { return attachCount; }, get session() { return { ...session }; } };
};

test("editor snapshots contain metadata and document capabilities while text is returned on demand", () => {
  const encoder = createViewEncoder();
  const Editor = protocol.nativeViewComponents.SftpTextEditor;
  const metadata = { docId: "doc-a", jobId: "job-a", version: 0, hostLabel: "host", path: "/a", encoding: "utf8", bom: false, newlines: "LF", permissions: 420, dirty: false, saving: false, restored: false, error: "", uncertainPath: null };
  const text = "x".repeat(2 * 1024 * 1024);
  let patched = 0;
  const tree = (disabled: boolean) => h(Editor, { docId: "doc-a", version: 0, metadata, disabled,
    onRequestDocument: () => ({ docId: "doc-a", version: 0, sequence: 0, text }),
    onPatch: () => { patched++; }, onSave() {}, onClose() {} });
  const first = encoder.encodeView({ tree: tree(false) }).tree;
  assert.ok(JSON.stringify(first).length < 2000);
  const readId = first.props.onRequestDocument.id;
  const patchId = first.props.onPatch.id;
  assert.equal(encoder.handlers.get(readId)().text.length, text.length);
  const blocked = encoder.encodeView({ tree: tree(true) }).tree;
  assert.equal(blocked.props.onRequestDocument.id, readId);
  assert.equal(blocked.props.onPatch.id, patchId);
  assert.equal(blocked.props.onSave, null);
  assert.equal(blocked.props.onClose, null);
  const patch = { docId: "doc-a", baseVersion: 0, sequence: 1, start: 0, deleteCount: 0, text: "尾字", undoOf: 1 };
  encoder.handlers.get(patchId)(patch);
  assert.equal(patched, 1);
  assert.throws(() => encoder.handlers.get(patchId)({ ...patch, redoOf: 1 }));
  assert.equal(patched, 1);
});

test("native editor close freezes input and drains the component tail before submitting close", async () => {
  const previousWindow = (globalThis as any).window;
  const events = new EventTarget();
  const frozen: Array<{ token: string; frozen: boolean }> = [];
  let finishLocal!: () => void;
  const local = new Promise<void>(resolve => { finishLocal = resolve; });
  events.addEventListener("native-editor-freeze", event => frozen.push((event as CustomEvent).detail));
  events.addEventListener("native-editor-flush", event => (event as CustomEvent).detail.waitUntil(local));
  (globalThis as any).window = events;
  const fixture = await clientFixture("sftp-editor");
  try {
    const closing = fixture.bridge.close("lease-1");
    await tick();
    assert.equal(frozen.length, 1);
    const token = frozen[0].token;
    assert.equal(typeof token, "string");
    assert.ok(token.length > 0);
    assert.deepEqual(frozen, [{ token, frozen: true }]);
    assert.equal(fixture.requests.length, 0);
    const patch = fixture.bridge.event("last-character", []);
    await until(() => fixture.requests.length === 1, "last input was not submitted");
    fixture.requests[0].resolve({ ok: true, value: { revision: 1 } });
    await patch;
    finishLocal();
    await until(() => fixture.requests.length === 2, "close was not submitted after input");
    assert.equal(fixture.requests[1].args.command.operation, "close");
    fixture.requests[1].resolve({ ok: true, value: { revision: 1 } });
    await closing;
    assert.deepEqual(frozen, [{ token, frozen: true }, { token, frozen: false }]);
  } finally { finishLocal(); fixture.bridge.dispose(); (globalThis as any).window = previousWindow; }
});

test("application input flush ignores an old client and acknowledges the current editor tail", async () => {
  const previousWindow = (globalThis as any).window;
  const events = new EventTarget();
  let finishLocal!: () => void;
  const local = new Promise<void>(resolve => { finishLocal = resolve; });
  events.addEventListener("native-editor-flush", event => (event as CustomEvent).detail.waitUntil(local));
  (globalThis as any).window = events;
  const fixture = await clientFixture("sftp-editor");
  try {
    fixture.flushIntent("lease-1", { ...fixture.session, clientEpoch: fixture.session.clientEpoch - 1 });
    await tick();
    assert.equal(fixture.notifications.length, 0);
    fixture.flushIntent("lease-1");
    await tick();
    assert.equal(fixture.notifications.length, 0);
    finishLocal();
    await until(() => fixture.notifications.length === 1, "flush acknowledgement was not emitted");
    assert.deepEqual(fixture.notifications[0], { target: "main", event: "native-window-flushed", payload: { nonce: "flush-test", lease: "lease-1", session: fixture.session } });
  } finally { finishLocal(); fixture.bridge.dispose(); (globalThis as any).window = previousWindow; }
});

test("editor reload waits for local edits and native navigation authorization", async () => {
  const previousWindow = (globalThis as any).window, previousLocation = (globalThis as any).location;
  const events = new EventTarget();
  let finishLocal!: () => void, reloads = 0;
  const local = new Promise<void>(resolve => { finishLocal = resolve; });
  events.addEventListener("native-editor-flush", event => (event as CustomEvent).detail.waitUntil(local));
  (globalThis as any).window = events;
  (globalThis as any).location = { reload() { reloads++; } };
  const fixture = await clientFixture("sftp-editor");
  try {
    const reloading = fixture.bridge.reload();
    await tick();
    assert.equal(reloads, 0);
    assert.equal(fixture.notifications.length, 0);
    finishLocal();
    await reloading;
    assert.equal(reloads, 1);
    assert.deepEqual(fixture.notifications[0], { target: "native", event: "reload-prepared", payload: { expected: fixture.session, lease: "lease-1" } });
  } finally { finishLocal(); fixture.bridge.dispose(); (globalThis as any).window = previousWindow; (globalThis as any).location = previousLocation; }
});

test("client retains the first snapshot packet received before the attach response", async () => {
  const listeners = new Map<string, (value: { payload: unknown }) => void>();
  const session = { ownerEpoch: 3, clientEpoch: 8, windowId: "app-sftp" };
  let resolveAttach!: (value: typeof session) => void, attachStarted = false;
  const attaching = new Promise<typeof session>(resolve => { resolveAttach = resolve; });
  const bridge = new NativeWindowBridge({
    async listen(name: string, callback: (value: { payload: unknown }) => void) { listeners.set(name, callback); return () => listeners.delete(name); },
    async invoke(name: string) {
      if (name === "native_window_attach") { attachStarted = true; return await attaching; }
      if (name === "native_window_client_ready") return;
      throw new Error(`Unexpected attach-order command ${name}`);
    },
  });
  try {
    const connecting = bridge.connect(); await tick(); assert.equal(attachStarted, true);
    const view = { kind: "sftp", lease: "retained-sftp", title: "SFTP 文件管理", tree: "完整的第一帧", footer: null, modal: false, blocked: false };
    const serialized = JSON.stringify(view), middle = Math.floor(serialized.length / 2);
    const emit = (sequence: number, frame: unknown) => listeners.get("native-window-snapshot")?.({ payload: { session, sequence, frame } });
    // Rust notifies main before native_window_attach returns this same session.
    emit(1, { type: "data", revision: 17, part: 0, total: 2, data: serialized.slice(0, middle) });
    await tick(); assert.equal(bridge.getSnapshot().view, null);
    resolveAttach(session); await connecting;
    emit(2, { type: "data", revision: 17, part: 1, total: 2, data: serialized.slice(middle) });
    emit(3, { type: "commit", revision: 17 }); await tick();
    assert.equal(bridge.getSnapshot().error, "", "a packet delivered before the attach response must remain in the ordered receive queue");
    assert.deepEqual(bridge.getSnapshot().view, view); assert.equal(bridge.getSnapshot().ready, false);
    await bridge.ackDisplayed(view.lease, 17); assert.equal(bridge.getSnapshot().ready, true);
  } finally { resolveAttach(session); bridge.dispose(); }
});

test("an old display acknowledgement cannot unlock repeated revision chunks before their commit", async () => {
  const fixture = await clientFixture("sftp");
  const releaseReady = fixture.holdReady();
  try {
    await fixture.publish(fixture.frame(2), fixture.session, 2, false);
    const acknowledgement = fixture.bridge.ackDisplayed("lease-1", 2); await tick();
    const serialized = JSON.stringify(fixture.frame(2)), middle = Math.floor(serialized.length / 2);
    await fixture.publish({ type: "data", revision: 2, part: 0, total: 2, data: serialized.slice(0, middle) }, fixture.session, 3, false);
    releaseReady(); await acknowledgement;
    assert.equal(fixture.bridge.getSnapshot().updating, true, "an acknowledgement for the previous complete snapshot cannot finish the new assembly with the same revision");
    assert.equal(fixture.bridge.getSnapshot().ready, true);
    const pending = fixture.bridge.event("during-repeated-revision", []); await tick(); assert.equal(fixture.requests.length, 0);
    await fixture.publish({ type: "data", revision: 2, part: 1, total: 2, data: serialized.slice(middle) }, fixture.session, 4, false);
    await fixture.publish({ type: "commit", revision: 2 }, fixture.session, 5, false);
    assert.equal(fixture.bridge.getSnapshot().updating, true); assert.equal(fixture.requests.length, 0);
    await fixture.bridge.ackDisplayed("lease-1", 2); await tick(); assert.equal(fixture.requests.length, 1);
    fixture.requests[0].resolve({ ok: true, value: { revision: 2 } }); await pending;
    assert.equal(fixture.bridge.getSnapshot().updating, false);
  } finally { releaseReady(); fixture.bridge.dispose(); }
});

test("a displayed revision completes an accepted request while higher revision chunks continue arriving", async () => {
  for (const acknowledgeBeforeChunk of [true, false]) {
    const fixture = await clientFixture("sftp");
    const releaseReady = fixture.holdReady();
    try {
      let completed = false;
      const accepted = fixture.bridge.event("first-edit", []).then(value => { completed = true; return value; });
      await tick();
      fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
      await tick();
      // Main may coalesce requested revision 2 into a newer complete revision 3.
      await fixture.publish(fixture.frame(3), fixture.session, 2, false);
      let acknowledgement: Promise<void>;
      if (acknowledgeBeforeChunk) {
        acknowledgement = fixture.bridge.ackDisplayed("lease-1", 3);
        await tick();
      }
      const serialized = JSON.stringify(fixture.frame(4)), middle = Math.floor(serialized.length / 2);
      await fixture.publish({ type: "data", revision: 4, part: 0, total: 2, data: serialized.slice(0, middle) }, fixture.session, 3, false);
      if (!acknowledgeBeforeChunk) {
        acknowledgement = fixture.bridge.ackDisplayed("lease-1", 3);
        await tick();
      }
      assert.equal(completed, false, "a DOM commit without a successful native ACK is insufficient");
      releaseReady();
      await acknowledgement!;
      await accepted;
      assert.equal(fixture.bridge.getSnapshot().ready, true);
      assert.equal(fixture.bridge.getSnapshot().updating, true);
      assert.equal(fixture.bridge.getSnapshot().revision, 3);

      const explicit = fixture.bridge.event("next-explicit-edit", []);
      await tick();
      assert.equal(fixture.requests.length, 2, "ongoing progress must not starve the next explicit gesture on acknowledged DOM");
      assert.equal(fixture.requests[1].args.command.args.revision, 3);
      fixture.requests[1].resolve({ ok: true, value: { revision: 3 } });
      await explicit;
      await fixture.publish({ type: "data", revision: 4, part: 1, total: 2, data: serialized.slice(middle) }, fixture.session, 4, false);
      await fixture.publish({ type: "commit", revision: 4 }, fixture.session, 5);
      assert.equal(fixture.bridge.getSnapshot().updating, false);
      assert.equal(fixture.bridge.getSnapshot().error, "");
      assert.equal(fixture.attachCount, 1);
    } finally {
      releaseReady();
      fixture.bridge.dispose();
    }
  }
});

test("a gesture waiting for displayed DOM does not chase later complete revisions", async () => {
  const fixture = await clientFixture("sftp");
  const releaseReady = fixture.holdReady();
  try {
    await fixture.publish(fixture.frame(2), fixture.session, 2, false);
    const gesture = fixture.bridge.event("displayed-second-view", []);
    await tick();
    assert.equal(fixture.requests.length, 0);
    const acknowledgement = fixture.bridge.ackDisplayed("lease-1", 2);
    await tick();
    await fixture.publish(fixture.frame(3), fixture.session, 3, false);
    releaseReady();
    await acknowledgement;
    await tick();
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].args.command.args.revision, 2);
    assert.equal(fixture.bridge.getSnapshot().updating, true, "ACK 2 cannot acknowledge the newer complete revision 3");
    fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
    await gesture;
    await fixture.bridge.ackDisplayed("lease-1", 3);
    assert.equal(fixture.bridge.getSnapshot().updating, false);
  } finally {
    releaseReady();
    fixture.bridge.dispose();
  }
});

test("a repeated complete revision requires a fresh DOM ACK even without multipart frames", async () => {
  const fixture = await clientFixture("sftp");
  const releaseReady = fixture.holdReady();
  try {
    await fixture.publish(fixture.frame(2), fixture.session, 2, false);
    const oldAcknowledgement = fixture.bridge.ackDisplayed("lease-1", 2);
    await tick();
    await fixture.publish(fixture.frame(2), fixture.session, 3, false);
    releaseReady();
    await oldAcknowledgement;
    const gesture = fixture.bridge.event("after-repeat", []);
    await tick();
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.bridge.getSnapshot().updating, true);
    await fixture.bridge.ackDisplayed("lease-1", 2);
    await tick();
    assert.equal(fixture.requests.length, 1);
    fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
    await gesture;
  } finally {
    releaseReady();
    fixture.bridge.dispose();
  }
});

test("required display authority can be acknowledged while a higher revision is still assembling", async () => {
  const fixture = await clientFixture("sftp");
  const releaseReady = fixture.holdReady();
  try {
    const refused = fixture.bridge.event("retired-capability", []).catch((error: unknown) => String(error));
    await tick();
    fixture.requests[0].resolve({ ok: false, error: { notAccepted: { code: "staleCapability", message: "操作未执行，请重新明确操作", lease: "lease-1", revision: 3 } } });
    assert.match(await refused, /未执行/);
    const acknowledgements = fixture.readyCalls.length;
    const lowerCredit = fixture.bridge.ackDisplayed("lease-1", 1);
    await tick();
    assert.equal(fixture.readyCalls.length, acknowledgements + 1);
    assert.equal(fixture.bridge.getSnapshot().ready, false, "lower DOM credit does not satisfy the authoritative input floor");
    await fixture.publish(fixture.frame(3), fixture.session, 2, false);
    const acknowledgement = fixture.bridge.ackDisplayed("lease-1", 3);
    await tick();
    const serialized = JSON.stringify(fixture.frame(4)), middle = Math.floor(serialized.length / 2);
    await fixture.publish({ type: "data", revision: 4, part: 0, total: 2, data: serialized.slice(0, middle) }, fixture.session, 3, false);
    const explicit = fixture.bridge.event("new-explicit-capability", []);
    await tick();
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.bridge.getSnapshot().ready, false);
    releaseReady();
    await lowerCredit;
    await acknowledgement;
    await tick();
    assert.equal(fixture.requests.length, 2);
    assert.equal(fixture.requests[1].args.command.args.revision, 3);
    fixture.requests[1].resolve({ ok: true, value: { revision: 3 } });
    await explicit;
    assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.bridge.getSnapshot().updating, true);
    assert.equal(fixture.attachCount, 1);
  } finally {
    releaseReady();
    fixture.bridge.dispose();
  }
});

test("invalid multipart revisions fail closed before they can preserve display eligibility", async () => {
  for (const revision of [Number.NaN, Number.POSITIVE_INFINITY, 2.5, "2"]) {
    const fixture = await clientFixture("sftp");
    try {
      await fixture.publish({ type: "data", revision, part: 0, total: 2, data: "{" }, fixture.session, 2, false);
      assert.equal(fixture.bridge.getSnapshot().ready, false);
      assert.match(fixture.bridge.getSnapshot().error, /分块无效/);
      await fixture.bridge.ackDisplayed("lease-1", 1);
      assert.equal(fixture.bridge.getSnapshot().ready, false);
      assert.equal(fixture.requests.length, 0);
    } finally {
      fixture.bridge.dispose();
    }
  }
});

test("unknown or inconsistent multipart encodings fail closed before applying a snapshot", async () => {
  for (const mismatch of ["unknown", "part", "commit"]) {
    const fixture = await clientFixture("sftp");
    try {
      const serialized = JSON.stringify(fixture.frame(2)), middle = Math.floor(serialized.length / 2);
      await fixture.publish({ type: "data", revision: 2, part: 0, total: 2, data: serialized.slice(0, middle), encoding: mismatch === "unknown" ? "unknown" : undefined }, fixture.session, 2, false);
      if (mismatch !== "unknown") {
        await fixture.publish({ type: "data", revision: 2, part: 1, total: 2, data: serialized.slice(middle), encoding: mismatch === "part" ? "gzip-base64" : undefined }, fixture.session, 3, false);
        if (mismatch === "commit") await fixture.publish({ type: "commit", revision: 2, encoding: "gzip-base64" }, fixture.session, 4, false);
      }
      assert.equal(fixture.bridge.getSnapshot().ready, false);
      assert.match(fixture.bridge.getSnapshot().error, /编码/);
      assert.equal(fixture.bridge.getSnapshot().revision, 1);
    } finally {
      fixture.bridge.dispose();
    }
  }
});

test("a corrupt compressed commit revokes the client without applying partial decoded content", async () => {
  const fixture = await clientFixture("sftp"), oldView = fixture.bridge.getSnapshot().view;
  try {
    await fixture.publish({ type: "data", revision: 2, part: 0, total: 1, data: btoa("not a gzip stream"), encoding: "gzip-base64" }, fixture.session, 2, false);
    await fixture.publish({ type: "commit", revision: 2, encoding: "gzip-base64" }, fixture.session, 3, false);
    await until(() => fixture.bridge.getSnapshot().error !== "", "corrupt gzip did not revoke its client session");
    assert.equal(fixture.bridge.getSnapshot().ready, false);
    assert.equal(fixture.bridge.getSnapshot().view, oldView);
    assert.equal(fixture.bridge.getSnapshot().revision, 1);
    await fixture.bridge.ackDisplayed("lease-1", 1);
    assert.equal(fixture.bridge.getSnapshot().ready, false);
  } finally {
    fixture.bridge.dispose();
  }
});

test("preparation and reattach immediately freeze an old source while its gzip commit is decoding", async () => {
  const OriginalDecompressionStream = globalThis.DecompressionStream;
  for (const replaceSession of [false, true]) {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    class HeldDecompressionStream {
      readonly readable: ReadableStream<Uint8Array>;
      readonly writable: WritableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const decompression = new OriginalDecompressionStream(format);
        this.writable = decompression.writable;
        this.readable = decompression.readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            enter();
            await gate;
            controller.enqueue(chunk);
          },
        }));
      }
    }
    (globalThis as any).DecompressionStream = HeldDecompressionStream;
    const fixture = await clientFixture("sftp");
    const oldView = fixture.bridge.getSnapshot().view;
    const obsoleteViews: unknown[] = [];
    const unsubscribe = fixture.bridge.subscribe(() => {
      const state = fixture.bridge.getSnapshot();
      if (state.revision === 2 && state.view?.lease === "lease-1") obsoleteViews.push(state.view);
    });
    try {
      const oldFrame = { ...fixture.frame(2), view: { ...fixture.frame(2).view, tree: "x".repeat(2 * 1024 * 1024 + 1) } };
      const payload = await encodeNativeWindowPayload(JSON.stringify(oldFrame));
      assert.equal(payload.encoding, "gzip-base64");
      await fixture.publish({ type: "data", revision: 2, part: 0, total: 1, data: payload.data, encoding: payload.encoding }, fixture.session, 2, false);
      await fixture.publish({ type: "commit", revision: 2, encoding: payload.encoding }, fixture.session, 3, false);
      await entered;
      if (replaceSession) await fixture.bridge.reconnect();
      else await fixture.prepare("lease-2");
      assert.equal(fixture.bridge.getSnapshot().ready, false, "a preparation must freeze the retained DOM before the old decode returns");
      assert.equal(fixture.bridge.getSnapshot().view, oldView);
      await fixture.bridge.ackDisplayed("lease-1", 1);
      assert.equal(fixture.bridge.getSnapshot().ready, false);
      release();
      const nextRevision = replaceSession ? 1 : 3;
      await fixture.publish(fixture.frame(nextRevision, "lease-2"), fixture.session, replaceSession ? 1 : 4, false);
      await until(() => fixture.bridge.getSnapshot().view?.lease === "lease-2", "new source did not replace the discarded old decode");
      assert.deepEqual(obsoleteViews, []);
      assert.equal(fixture.bridge.getSnapshot().ready, false);
      await fixture.bridge.ackDisplayed("lease-2", nextRevision);
      assert.equal(fixture.bridge.getSnapshot().ready, true);
      assert.equal(fixture.bridge.getSnapshot().error, "");
    } finally {
      release();
      unsubscribe();
      fixture.bridge.dispose();
      (globalThis as any).DecompressionStream = OriginalDecompressionStream;
    }
  }
});

test("an acknowledged required revision completes while a later gzip snapshot is still decoding", async () => {
  const fixture = await clientFixture("sftp");
  const releaseReady = fixture.holdReady();
  const OriginalDecompressionStream = globalThis.DecompressionStream;
  let entered!: () => void, releaseDecode!: () => void;
  const decoding = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { releaseDecode = resolve; });
  class HeldDecompressionStream {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    constructor(format: CompressionFormat) {
      const stream = new OriginalDecompressionStream(format);
      this.writable = stream.writable;
      this.readable = stream.readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        async transform(chunk, controller) { entered(); await gate; controller.enqueue(chunk); },
      }));
    }
  }
  (globalThis as any).DecompressionStream = HeldDecompressionStream;
  try {
    const operation = fixture.bridge.event("load-more", []);
    await tick();
    await fixture.publish(fixture.frame(2), fixture.session, 2, false);
    fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
    await tick();
    const acknowledgement = fixture.bridge.ackDisplayed("lease-1", 2);
    await tick();
    const next = { ...fixture.frame(3), view: { ...fixture.frame(3).view, tree: "next directory contents ".repeat(100_000) } };
    const payload = await encodeNativeWindowPayload(JSON.stringify(next));
    assert.equal(payload.encoding, "gzip-base64");
    await fixture.publish({ type: "data", revision: 3, part: 0, total: 1, data: payload.data, encoding: payload.encoding }, fixture.session, 3, false);
    await fixture.publish({ type: "commit", revision: 3, encoding: payload.encoding }, fixture.session, 4, false);
    await decoding;
    releaseReady();
    await acknowledgement;
    await operation;
    assert.equal(fixture.bridge.getSnapshot().revision, 2);
    assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.bridge.getSnapshot().error, "");
    assert.equal(fixture.requests.length, 1);
    releaseDecode();
    await until(() => fixture.bridge.getSnapshot().revision === 3, "later gzip view did not finish after its decode gate opened");
    await fixture.bridge.ackDisplayed("lease-1", 3);
    assert.equal(fixture.bridge.getSnapshot().ready, true);
  } finally {
    releaseReady();
    releaseDecode();
    fixture.bridge.dispose();
    (globalThis as any).DecompressionStream = OriginalDecompressionStream;
  }
});

test("preparing a new lease disables the old view until the desired lease is actually displayed", async () => {
  const fixture = await clientFixture(), oldView = fixture.bridge.getSnapshot().view;
  const releaseReady = fixture.holdReady();
  try {
    const oldAcknowledgement = fixture.bridge.ackDisplayed("lease-1", 1); await tick();
    await fixture.prepare("lease-2");
    assert.equal(fixture.bridge.getSnapshot().ready, false, "native activation for a new source must not expose the retained old view as interactive");
    assert.equal(fixture.bridge.getSnapshot().updating, true); assert.equal(fixture.bridge.getSnapshot().view, oldView);
    releaseReady(); await oldAcknowledgement; assert.equal(fixture.bridge.getSnapshot().ready, false);
    const acknowledgements = fixture.readyCalls.length;
    await fixture.bridge.ackDisplayed("lease-1", 1); assert.equal(fixture.readyCalls.length, acknowledgements);
    const oldClick = fixture.bridge.event("retained-old-button", [], { lease: "lease-1" }).catch((error: unknown) => String(error));
    await tick(); assert.equal(fixture.requests.length, 0);
    // Consuming this old complete packet must preserve strict packet numbering
    // without letting its lease or higher revision replace the desired source.
    await fixture.publish(fixture.frame(2, "lease-1"), fixture.session, 2, false);
    assert.equal(fixture.bridge.getSnapshot().view, oldView); assert.equal(fixture.bridge.getSnapshot().revision, 1);
    assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.publish(fixture.frame(3, "lease-2"), fixture.session, 3, false);
    assert.equal(fixture.bridge.getSnapshot().view.lease, "lease-2"); assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.bridge.ackDisplayed("lease-2", 3); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.match(await oldClick, /来源已变化/); assert.equal(fixture.requests.length, 0, "an old DOM callback must never replay against the new source");
    assert.equal(fixture.bridge.getSnapshot().error, "");
  } finally { releaseReady(); fixture.bridge.dispose(); }
});

test("preparing a new lease preserves an in-flight old assembly until its packets are consumed", async () => {
  const fixture = await clientFixture(), oldView = fixture.bridge.getSnapshot().view;
  try {
    const serialized = JSON.stringify(fixture.frame(2, "lease-1")), middle = Math.floor(serialized.length / 2);
    await fixture.publish({ type: "data", revision: 2, part: 0, total: 2, data: serialized.slice(0, middle) }, fixture.session, 2, false);
    await fixture.prepare("lease-2"); assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.publish({ type: "data", revision: 2, part: 1, total: 2, data: serialized.slice(middle) }, fixture.session, 3, false);
    await fixture.publish({ type: "commit", revision: 2 }, fixture.session, 4, false);
    assert.equal(fixture.bridge.getSnapshot().error, ""); assert.equal(fixture.bridge.getSnapshot().view, oldView);
    assert.equal(fixture.bridge.getSnapshot().ready, false); assert.equal(fixture.bridge.getSnapshot().updating, true);
    await fixture.publish(fixture.frame(3, "lease-2"), fixture.session, 5, false);
    await fixture.bridge.ackDisplayed("lease-2", 3); assert.equal(fixture.bridge.getSnapshot().ready, true);
  } finally { fixture.bridge.dispose(); }
});

test("preparing notices ignore stale sessions and preserve an already displayed lease", async () => {
  const fixture = await clientFixture(), oldView = fixture.bridge.getSnapshot().view;
  try {
    await fixture.prepare("lease-2", { ...fixture.session, clientEpoch: fixture.session.clientEpoch - 1 });
    assert.equal(fixture.bridge.getSnapshot().ready, true); assert.equal(fixture.bridge.getSnapshot().updating, false);
    await fixture.prepare("lease-1");
    assert.equal(fixture.bridge.getSnapshot().view, oldView); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.bridge.getSnapshot().updating, false);
  } finally { fixture.bridge.dispose(); }
});

test("preparing notices delivered before attach remain ordered ahead of the first snapshot", async () => {
  const listeners = new Map<string, (value: { payload: unknown }) => void>();
  const session = { ownerEpoch: 3, clientEpoch: 8, windowId: "app-host" };
  let resolveAttach!: (value: typeof session) => void;
  const attaching = new Promise<typeof session>(resolve => { resolveAttach = resolve; });
  const bridge = new NativeWindowBridge({
    async listen(name: string, callback: (value: { payload: unknown }) => void) { listeners.set(name, callback); return () => listeners.delete(name); },
    async invoke(name: string) {
      if (name === "native_window_attach") return await attaching;
      if (name === "native_window_client_ready") return;
      throw new Error(`Unexpected preparing-order command ${name}`);
    },
  });
  try {
    const connecting = bridge.connect(); await tick();
    const frame = (revision: number, lease: string) => ({ type: "view", revision, view: { kind: "host", lease, title: lease, tree: null, modal: true, blocked: false } });
    listeners.get("native-window-preparing")?.({ payload: { session, lease: "lease-new" } });
    listeners.get("native-window-snapshot")?.({ payload: { session, sequence: 1, frame: frame(1, "lease-old") } });
    await tick(); resolveAttach(session); await connecting; await tick();
    assert.equal(bridge.getSnapshot().view, null, "a preparation queued before attach must reject the following obsolete first frame after attach resolves");
    listeners.get("native-window-snapshot")?.({ payload: { session, sequence: 2, frame: frame(2, "lease-new") } });await tick();
    assert.equal(bridge.getSnapshot().view.lease, "lease-new"); assert.equal(bridge.getSnapshot().ready, false);
    await bridge.ackDisplayed("lease-new", 2); assert.equal(bridge.getSnapshot().ready, true);
  } finally { resolveAttach(session); bridge.dispose(); }
});

test("an old request rejected during preparation cannot revoke the desired source session", async () => {
  const fixture = await clientFixture();
  try {
    const oldRequest = fixture.bridge.event("old-capability", [], { lease: "lease-1" }).catch((error: unknown) => String(error));
    await tick(); assert.equal(fixture.requests.length, 1);
    await fixture.prepare("lease-2"); assert.equal(fixture.bridge.getSnapshot().ready, false);
    fixture.requests[0].resolve({ ok: false, error: "旧来源已替换" }); assert.match(await oldRequest, /旧来源已替换/);
    assert.equal(fixture.bridge.getSnapshot().error, ""); assert.equal(fixture.bridge.getSnapshot().updating, true);
    await fixture.publish(fixture.frame(2, "lease-2"), fixture.session, 2, false);
    await fixture.bridge.ackDisplayed("lease-2", 2); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.requests.length, 1);
  } finally { fixture.bridge.dispose(); }
});

test("an unaccepted request reply prepares the desired source before its late notice without reattaching or replaying", async () => {
  const fixture = await clientFixture(), session = fixture.session;
  try {
    const oldRequest = fixture.bridge.event("old-capability", [], { lease: "lease-1" }).catch((error: unknown) => String(error));
    await tick(); assert.equal(fixture.requests.length, 1);
    fixture.requests[0].resolve({ ok: false, error: "本次操作未受理", preparing: { session, lease: "lease-2" } });
    assert.match(await oldRequest, /本次操作未受理/);
    assert.equal(fixture.bridge.getSnapshot().error, "", "a validated unaccepted reply must retain the session before its separate preparing notice arrives");
    assert.equal(fixture.bridge.getSnapshot().ready, false); assert.equal(fixture.bridge.getSnapshot().updating, true);
    await fixture.prepare("lease-2");
    await fixture.publish(fixture.frame(2, "lease-2"), session, 2, false);
    await fixture.bridge.ackDisplayed("lease-2", 2);
    assert.equal(fixture.bridge.getSnapshot().ready, true); assert.equal(fixture.bridge.getSnapshot().view.lease, "lease-2");
    assert.equal(fixture.attachCount, 1); assert.equal(fixture.requests.length, 1);
    assert.deepEqual(fixture.session, session); assert.equal(fixture.bridge.getSnapshot().error, "");
  } finally { fixture.bridge.dispose(); }
});

test("a stale preparation reply cannot replace a newer desired source that has already been displayed", async () => {
  const fixture = await clientFixture(), session = fixture.session;
  try {
    const oldRequest = fixture.bridge.event("source-a-capability", [], { lease: "lease-1" }).catch((error: unknown) => String(error));
    await tick(); assert.equal(fixture.requests.length, 1);
    await fixture.prepare("lease-c");
    await fixture.publish(fixture.frame(3, "lease-c"), session, 2, false);
    await fixture.bridge.ackDisplayed("lease-c", 3); const displayed = fixture.bridge.getSnapshot().view;
    fixture.requests[0].resolve({ ok: false, error: "来源 A 未受理", preparing: { session, lease: "lease-b" } });
    assert.match(await oldRequest, /未受理/);
    assert.equal(fixture.bridge.getSnapshot().view, displayed); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.bridge.getSnapshot().updating, false); assert.equal(fixture.bridge.getSnapshot().error, "");
    await fixture.publish(fixture.frame(4, "lease-b"), session, 3, false);
    assert.equal(fixture.bridge.getSnapshot().view, displayed); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.attachCount, 1); assert.equal(fixture.requests.length, 1);
  } finally { fixture.bridge.dispose(); }
});

test("default native transport binds every listener through the actual current WebviewWindow API", async () => {
  const previousWindow = (globalThis as any).window, calls: { command: string; args: any }[] = [];
  let callback = 0;
  (globalThis as any).window = {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "app-hub" }, currentWebview: { label: "app-hub" } },
      transformCallback: () => ++callback,
      invoke: async (command: string, args: unknown) => {
        calls.push({ command, args });
        if (command === "plugin:event|listen") return callback;
        if (command === "plugin:event|unlisten") return;
        if (command === "native_window_attach") return { ownerEpoch: 7, clientEpoch: 2, windowId: "app-hub" };
        throw new Error(`Unexpected default native transport command ${command}`);
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  };
  const bridge = new NativeWindowBridge();
  try {
    await bridge.connect();
    const subscriptions = calls.filter(call => call.command === "plugin:event|listen");
    assert.deepEqual(subscriptions.map(call => call.args.event).sort(), ["native-window-snapshot", "native-window-preparing", "native-window-ready", "native-window-reload-intent", "native-window-resume-inputs", "native-window-revoked", "native-window-close-intent", "native-window-flush", "native-window-auth-clear"].sort());
    for (const subscription of subscriptions) assert.deepEqual(subscription.args.target, { kind: "WebviewWindow", label: "app-hub" }, `${subscription.args.event} must not listen to other windows through target Any`);
  } finally { bridge.dispose(); await tick(); (globalThis as any).window = previousWindow; }
});

test("an unaccepted capability preserves its authoritative input floor across lower DOM acknowledgements without replay", async () => {
  const fixture = await clientFixture(), releaseReady = fixture.holdReady();
  try {
    const oldAcknowledgement = fixture.bridge.ackDisplayed("lease-1", 1); await tick();
    const action = fixture.bridge.event("retired-button", []).catch((error: unknown) => String(error)); await tick();
    fixture.requests[0].resolve({ ok: false, error: { notAccepted: { code: "staleCapability", message: "界面已更新，刚才的操作未执行；后续排队输入或保存已取消，请核对最新内容后重新操作。", lease: "lease-1", revision: 3 } } });
    assert.match(await action, /操作未执行/); assert.equal(fixture.bridge.getSnapshot().error, "");
    releaseReady(); await oldAcknowledgement; assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.publish(fixture.frame(2), fixture.session, 2, false); const acknowledgements = fixture.readyCalls.length;
    await fixture.bridge.ackDisplayed("lease-1", 2); assert.equal(fixture.readyCalls.length, acknowledgements + 1); assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.publish(fixture.frame(3), fixture.session, 3, false); assert.equal(fixture.bridge.getSnapshot().ready, false);
    await fixture.bridge.ackDisplayed("lease-1", 3); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.attachCount, 1); assert.equal(fixture.requests.length, 1);
  } finally { releaseReady(); fixture.bridge.dispose(); }
});

test("a late unaccepted old-source reply does not cancel an explicit action already queued for the new source", async () => {
  const fixture = await clientFixture();
  try {
    const oldAction = fixture.bridge.event("source-a", [], { lease: "lease-1" }).catch((error: unknown) => String(error)); await tick();
    await fixture.prepare("lease-c"); await fixture.publish(fixture.frame(3, "lease-c"), fixture.session, 2, false); await fixture.bridge.ackDisplayed("lease-c", 3);
    const explicitNewAction = fixture.bridge.event("source-c", [], { lease: "lease-c" });
    fixture.requests[0].resolve({ ok: false, error: { notAccepted: { code: "staleCapability", message: "旧来源操作未受理", lease: "lease-1", revision: 2 } } });
    assert.match(await oldAction, /未受理/); await tick(); assert.equal(fixture.requests.length, 2);
    assert.equal(fixture.requests[1].args.command.args.lease, "lease-c"); fixture.requests[1].resolve({ ok: true, value: { revision: 3 } }); await explicitNewAction;
    assert.equal(fixture.bridge.getSnapshot().view.lease, "lease-c"); assert.equal(fixture.bridge.getSnapshot().ready, true);
    assert.equal(fixture.bridge.getSnapshot().bridgeError, ""); assert.equal(fixture.bridge.getSnapshot().error, ""); assert.equal(fixture.attachCount, 1);
  } finally { fixture.bridge.dispose(); }
});

test("ordinary handler failures and malformed unaccepted replies retain the closed-session fault policy", async () => {
  for (const error of ["已开始的操作失去响应，结果未知", { notAccepted: { code: "staleCapability", message: "invalid authority", revision: 2 } }, { notAccepted: { code: "unknown", message: "invalid code", lease: "lease-1", revision: 2 } }]) {
    const fixture = await clientFixture();
    try {
      const action = fixture.bridge.event("started-handler", []).catch((cause: unknown) => String(cause)); await tick();
      fixture.requests[0].resolve({ ok: false, error }); await action;
      assert.equal(fixture.bridge.getSnapshot().ready, false); assert.notEqual(fixture.bridge.getSnapshot().error, "");
      await fixture.publish(fixture.frame(2), fixture.session, 2, false); assert.equal(fixture.bridge.getSnapshot().ready, false);
      assert.equal(fixture.attachCount, 1); assert.equal(fixture.requests.length, 1);
    } finally { fixture.bridge.dispose(); }
  }
});

test("an urgent unaccepted reply cancels an older input already waiting for snapshot stability", async () => {
  const fixture = await clientFixture();
  try {
    const urgent = fixture.bridge.event("retired-urgent", [], { urgent: true }).catch((error: unknown) => String(error)); await tick(); assert.equal(fixture.requests.length, 1);
    const serialized = JSON.stringify(fixture.frame(2)), middle = Math.floor(serialized.length / 2);
    await fixture.publish({ type: "data", revision: 2, part: 0, total: 2, data: serialized.slice(0, middle) }, fixture.session, 2, false);
    await fixture.publish({ type: "data", revision: 2, part: 1, total: 2, data: serialized.slice(middle) }, fixture.session, 3, false);
    await fixture.publish({ type: "commit", revision: 2 }, fixture.session, 4, false);
    const oldInput = fixture.bridge.event("old-input", ["unsubmitted tail"]).catch((error: unknown) => String(error)); await tick(); assert.equal(fixture.requests.length, 1);
    fixture.requests[0].resolve({ ok: false, error: { notAccepted: { code: "staleCapability", message: "界面已更新，刚才的操作未执行；后续排队输入或保存已取消，请核对最新内容后重新操作。", lease: "lease-1", revision: 2 } } });
    assert.match(await urgent, /未执行/);
    await fixture.bridge.ackDisplayed("lease-1", 2);
    assert.match(await oldInput, /排队输入或保存已取消/);
    assert.equal(fixture.requests.length, 1, "an input invalidated while awaiting stability must never reach native IPC");
    assert.equal(fixture.bridge.getSnapshot().ready, true); assert.equal(fixture.bridge.getSnapshot().error, "");
    assert.match(fixture.bridge.getSnapshot().bridgeError, /后续排队输入或保存已取消/); assert.equal(fixture.attachCount, 1);
  } finally { fixture.bridge.dispose(); }
});

test("client serializes edits and waits for the acknowledged view before submitting the next event", async () => {
  const fixture = await clientFixture();
  const first = fixture.bridge.event("field", ["first"]);
  const second = fixture.bridge.event("submit", []);
  await tick(); assert.equal(fixture.requests.length, 1);
  fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
  await tick(); assert.equal(fixture.requests.length, 1);
  await fixture.publish(fixture.frame(2)); await first;
  await tick(); assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[1].args.command.args.revision, 2);
  assert.equal(fixture.requests[1].args.command.args.lease, "lease-1");
  fixture.requests[1].resolve({ ok: true, value: { revision: 2 } }); await second;
  fixture.bridge.dispose();
});

test("client rejects old queued events after reattach and ignores an old session's late fault", async () => {
  const fixture = await clientFixture(), oldSession = fixture.session;
  const first = fixture.bridge.event("field", ["first"]);
  const second = fixture.bridge.event("submit", []).catch((error: unknown) => String(error));
  await tick(); assert.equal(fixture.requests.length, 1);
  await fixture.bridge.reconnect(); await fixture.publish(fixture.frame(1, "lease-2"));
  assert.equal(fixture.bridge.getSnapshot().revision, 1);
  fixture.requests[0].resolve({ ok: true, value: { revision: 7 } }); await first;
  assert.match(await second, /来源已变化/); assert.equal(fixture.requests.length, 1);
  await fixture.publish({ type: "fault", message: "old failure" }, oldSession, 2);
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  fixture.bridge.dispose();
});

test("authentication cancellation reaches main while a response is still waiting", async () => {
  const fixture = await clientFixture();
  const response = fixture.bridge.event("respond", ["synthetic"]).catch((error: unknown) => String(error));
  await tick();
  const cancel = fixture.bridge.event("cancel", [], { urgent: true }); await tick();
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[0].args.requestId, 1); assert.equal(fixture.requests[1].args.requestId, 2);
  fixture.requests[1].resolve({ ok: true, value: { revision: 2 } });
  await fixture.publish(fixture.frame(2, "next-prompt")); await cancel;
  fixture.requests[0].resolve({ ok: false, error: "Old prompt cancelled" }); await response;
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  fixture.bridge.dispose();
});

test("client keeps acknowledged same-lease DOM usable during higher revision chunks and fails closed on gaps", async () => {
  const fixture = await clientFixture(), serialized = JSON.stringify(fixture.frame(2));
  await fixture.publish({ type: "data", revision: 2, part: 0, total: 2, data: serialized.slice(0, 24) });
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  assert.equal(fixture.bridge.getSnapshot().updating, true);
  assert.equal(fixture.bridge.getSnapshot().view.title, "测试表单");
  const pending = fixture.bridge.event("while-updating", []);
  await tick(); assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].args.command.args.revision, 1, "a gesture uses the acknowledged visible DOM, never the unassembled higher revision");
  fixture.requests[0].resolve({ ok: true, value: { revision: 1 } }); await pending;
  assert.equal(fixture.bridge.getSnapshot().updating, true, "using the visible DOM must not pretend the higher assembly has completed");
  await fixture.publish({ type: "data", revision: 2, part: 1, total: 2, data: serialized.slice(24) });
  await fixture.publish({ type: "commit", revision: 2 });
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  assert.equal(fixture.bridge.getSnapshot().revision, 2);
  await tick(); assert.equal(fixture.requests.length, 1);
  await fixture.publish(fixture.frame(3), fixture.session, 9);
  assert.equal(fixture.bridge.getSnapshot().ready, false);
  assert.match(fixture.bridge.getSnapshot().error, /更新不完整/);
  fixture.bridge.dispose();
});

test("new prompt lease is not acknowledged until the actual display commit is reported", async () => {
  const fixture = await clientFixture(), acknowledged = fixture.readyCalls.length;
  await fixture.publish(fixture.frame(2, "new-prompt"), fixture.session, 2, false);
  assert.equal(fixture.bridge.getSnapshot().view.lease, "new-prompt");
  assert.equal(fixture.bridge.getSnapshot().ready, false);
  assert.equal(fixture.readyCalls.length, acknowledged);
  await fixture.bridge.ackDisplayed("lease-1", 1);
  assert.equal(fixture.readyCalls.length, acknowledged);
  await fixture.bridge.ackDisplayed("new-prompt", 2);
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  assert.equal(fixture.readyCalls.at(-1).lease, "new-prompt");
  assert.equal(fixture.readyCalls.at(-1).revision, 2, "publication credit carries the revision from the actual DOM commit");
  const staleClick = fixture.bridge.event("old-render-capability", [], { lease: "lease-1" });
  await assert.rejects(staleClick, /来源已变化/);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.bridge.getSnapshot().ready, true);
  fixture.bridge.dispose();
});

test("clipboard and download markers transmit only display data without owner callbacks", () => {
  const encoder = createViewEncoder();
  const result = encoder.encodeView({ tree: h(Fragment, null,
    h(protocol.NativeClipboardCopy, { text: "ssh synthetic@localhost", label: "复制 SSH 命令" }),
    h(protocol.NativeDownload, { text: '{"synthetic":true}', fileName: "original.json", label: "导出规则" })) });
  assert.equal(encoder.handlers.size, 0);
  assert.deepEqual(ids(result.tree), []);
  assert.match(JSON.stringify(result.tree), /NativeClipboardCopy/);
  assert.match(JSON.stringify(result.tree), /NativeDownload/);
});

test("SFTP and forward close intents drain the retained draft's final edit before closing", async () => {
  for (const kind of ["sftp", "forward"]) {
    const fixture = await clientFixture(kind);
    const edit = fixture.bridge.event("last-keystroke", ["tail"]);
    await tick(); fixture.closeIntent("lease-1"); await tick();
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].args.command.operation, "event");
    fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
    await tick(); assert.equal(fixture.requests.length, 1);
    await fixture.publish(fixture.frame(2)); await edit; await tick();
    assert.equal(fixture.requests.length, 2);
    assert.equal(fixture.requests[1].args.command.operation, "close");
    assert.equal(fixture.requests[1].args.command.args.lease, "lease-1");
    fixture.requests[1].resolve({ ok: true, value: null }); await tick();
    fixture.bridge.dispose();
  }
});

test("queued tool closes release only their current Surface focus and recover it after a failed close", async () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const elementDescriptor = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  type Surface = { kind: string; lease: string; isConnected: boolean; getAttribute(name: string): string | null; contains(element: FocusElement): boolean };
  let documentFocused = true;
  const document = { activeElement: null as FocusElement | null, body: null as FocusElement | null, hasFocus: () => documentFocused };
  class FocusElement {
    isConnected = true;
    blurs = 0;
    focuses: unknown[] = [];
    readonly surface: Surface | null;
    constructor(surface: Surface | null = null) { this.surface = surface; }
    closest(selector: string) { return this.surface && selector.endsWith(`.native-window-${this.surface.kind}`) ? this.surface : null; }
    blur() { this.blurs++; document.activeElement = document.body; }
    focus(options?: unknown) { this.focuses.push(options); document.activeElement = this; }
  }
  const makeSurface = (kind: string, lease = "lease-1"): Surface => ({
    kind, lease, isConnected: true,
    getAttribute(name) { return name === "data-native-lease" ? this.lease : null; },
    contains(element) { return element.surface === this && element.isConnected; },
  });
  document.body = new FocusElement();
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: FocusElement });
  try {
    for (const kind of ["sftp", "forward"]) {
      const fixture = await clientFixture(kind);
      const field = new FocusElement(makeSurface(kind));
      document.activeElement = field;
      try {
        const edit = fixture.bridge.event("last-keystroke", ["最后尾字"]);
        await tick();
        const closing = fixture.bridge.close("lease-1");
        await tick();
        assert.equal(field.blurs, 0, "queued input keeps focus until its accepted revision has displayed");
        fixture.requests[0].resolve({ ok: true, value: { revision: 2 } });
        await tick();
        assert.equal(field.blurs, 0);
        await fixture.publish(fixture.frame(2));
        await edit;
        await tick();
        assert.equal(field.blurs, 1, "the same-lease field releases focus immediately before close IPC");
        assert.equal(fixture.requests[1].args.command.operation, "close");
        fixture.requests[1].resolve({ ok: true, value: null });
        await closing;

        field.focus();
        const refused = fixture.bridge.close("lease-1");
        await tick();
        assert.equal(document.activeElement, document.body);
        fixture.requests[2].resolve({ ok: false, error: "Synthetic close refusal" });
        await assert.rejects(refused, /Synthetic close refusal/);
        assert.equal(document.activeElement, field);
        assert.deepEqual(field.focuses.at(-1), { preventScroll: true });

        const interrupted = fixture.bridge.close("lease-1");
        await tick();
        const other = new FocusElement();
        other.focus();
        fixture.requests[3].reject(new Error("Synthetic transport failure"));
        await assert.rejects(interrupted, /Synthetic transport failure/);
        assert.equal(document.activeElement, other, "a failed close preserves the user's newer focus choice");

        field.focus();
        const disconnected = fixture.bridge.close("lease-1");
        await tick();
        const focusesBeforeDisconnect = field.focuses.length;
        field.surface!.isConnected = false;
        fixture.requests.at(-1)!.reject(new Error("Disconnected close failure"));
        await assert.rejects(disconnected, /Disconnected close failure/);
        assert.equal(field.focuses.length, focusesBeforeDisconnect, "a removed Surface cannot regain focus after close fails");
        field.surface!.isConnected = true;

        field.focus();
        const backgroundClose = fixture.bridge.close("lease-1");
        await tick();
        const focusesBeforeBackground = field.focuses.length;
        documentFocused = false;
        fixture.requests.at(-1)!.reject(new Error("Background close failure"));
        await assert.rejects(backgroundClose, /Background close failure/);
        assert.equal(field.focuses.length, focusesBeforeBackground, "a close failure cannot focus a background document");
        assert.equal(document.activeElement, document.body);
        documentFocused = true;

        field.focus();
        const busyFrame = fixture.frame(3);
        Object.assign(busyFrame.view, { busy: true });
        await fixture.publish(busyFrame);
        const beforeBusy = field.blurs;
        const busyClose = fixture.bridge.close("lease-1");
        await tick();
        fixture.requests.at(-1)!.resolve({ ok: true, value: null });
        await busyClose;
        assert.equal(field.blurs, beforeBusy, "a locally known busy view retains its editor focus");
        await fixture.publish(fixture.frame(4));

        const stale = fixture.bridge.close("retired-lease");
        await tick();
        fixture.requests.at(-1)!.resolve({ ok: false, error: "Wrong lease" });
        await assert.rejects(stale, /Wrong lease/);
        assert.equal(field.blurs, beforeBusy);

        const unrelated = new FocusElement(makeSurface(kind, "another-surface"));
        unrelated.focus();
        const unrelatedClose = fixture.bridge.close("lease-1");
        await tick();
        fixture.requests.at(-1)!.resolve({ ok: true, value: null });
        await unrelatedClose;
        assert.equal(unrelated.blurs, 0);

        const oldEdit = fixture.bridge.event("queued-before-reconnect", []);
        await tick();
        const oldEditRequest = fixture.requests.at(-1)!;
        field.focus();
        const oldClose = fixture.bridge.close("lease-1");
        const oldCloseResult = assert.rejects(oldClose, /来源已变化/);
        await fixture.bridge.reconnect();
        await fixture.publish(fixture.frame(5, "new-lease"));
        oldEditRequest.resolve({ ok: true, value: { revision: 4 } });
        await oldEdit;
        await oldCloseResult;
        assert.equal(field.blurs, beforeBusy, "a stale session cannot release the retained field's focus");
      } finally { fixture.bridge.dispose(); }
    }
    const fixture = await clientFixture("host");
    const field = new FocusElement(makeSurface("host"));
    document.activeElement = field;
    try {
      const closing = fixture.bridge.close("lease-1");
      await tick();
      fixture.requests[0].resolve({ ok: true, value: null });
      await closing;
      assert.equal(field.blurs, 0, "other native window kinds retain their existing close policy");
    } finally { fixture.bridge.dispose(); }
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else delete (globalThis as any).document;
    if (elementDescriptor) Object.defineProperty(globalThis, "HTMLElement", elementDescriptor);
    else delete (globalThis as any).HTMLElement;
  }
});

test("real React windows start at their named surface and preserve deliberate focus within an opening", { timeout: 30_000 }, async () => {
  const { build } = await import("esbuild");
  const { chromium } = await import("@playwright/test");
  const bundle = await build({
    stdin: { resolveDir: project, sourcefile: "native-focus-fixture.tsx", loader: "tsx", contents: `
      import React, {useEffect, useSyncExternalStore} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Button, TextField} from '@sukit/primitives';
      import {NativeWindowBridge, NativeWindowSurface} from './src/native-window-client';
      import {createViewEncoder, decodeNativeEventArgs, NativeAuthentication} from './src/native-view-protocol';
      const listeners=new Map(), encoder=createViewEncoder();
      const mode=new URL(location.href).searchParams.get('mode')??'typing';
      const auth=mode==='auth'||mode==='shared-auth';
      const kind=auth?'auth':mode==='mkdir'?'sftp-confirm':mode==='details'?'details':mode==='sftp'||mode==='forward'?mode:'host';
      const session={ownerEpoch:1,clientEpoch:1,windowId:'app-'+kind};
      let sequence=0, revision=0, value='', focusouts=0,lease=mode+'-source-1',leaseNumber=1,connected=false,operations=0,holdReady=false,busy=false;
      const readyResolvers=[],wireSnapshots=[],closeSnapshots=[],focusEvents=[];
      let authPromptId=1, authPromptText='Synthetic password prompt', authCanRemember=false;
      const authResponses=[], authSaves=[];
      document.addEventListener('focusin',ev=>focusEvents.push(ev.target.matches('.native-window-surface')?'panel':ev.target.tagName),true);
      let rejectClose=false;
      document.addEventListener('focusout',event=>{if(event.target instanceof HTMLInputElement)focusouts++;});
      const emit=frame=>listeners.get('native-window-snapshot')?.({payload:{session,sequence:++sequence,frame}});
      function newLease(){lease=mode+'-source-'+(++leaseNumber);encoder.reset();publish();}
      function publish(){
        const field=<TextField label={mode==='mkdir'?'新的远端名称':'连续输入'} value={value} autoFocus={mode==='mkdir'} onChange={event=>{value=event.target.value;publish();}}/>;
        const retainedScrollTree=<div>{field}
          <input type="checkbox" aria-label="保留选择" checked={true} onChange={()=>{}}/>
          <details open><summary>保留展开</summary><p>Expanded content</p></details>
          <div className="close-scroll-inner" style={{height:100,overflow:'auto'}}><div style={{height:900}}>Inner scroll content</div></div>
          <div style={{height:1000}}>Outer scroll content</div>
        </div>;
        const tree=auth?<NativeAuthentication scope={mode==='shared-auth'?'shared':undefined} promptId={String(authPromptId)} promptText={authPromptText}
          onRespond={response=>authResponses.push(response)} onRememberAndRespond={authCanRemember?response=>authSaves.push(response):undefined} onCancel={()=>{}}/>
          :mode==='details'?<Button onClick={()=>{operations++;connected=!connected;newLease();}}>{connected?'断开连接':'重新连接'}</Button>:kind==='sftp'||kind==='forward'?retainedScrollTree:field;
        const encoded=encoder.encodeView({tree});
        const frame={type:'view',revision:++revision,view:{kind,lease,opening:mode==='details'?'details-open':lease,title:'隔离焦点检查',tree:encoded.tree,description:null,footer:null,modal:true,blocked:false,busy}};
        wireSnapshots.push(JSON.stringify(frame));
        if(revision%2===0){const data=JSON.stringify(frame),mid=Math.floor(data.length/2);emit({type:'data',revision,part:0,total:2,data:data.slice(0,mid)});setTimeout(()=>{emit({type:'data',revision:frame.revision,part:1,total:2,data:data.slice(mid)});emit({type:'commit',revision:frame.revision});},2);}
        else emit(frame);
      }
      const bridge=new NativeWindowBridge({
        async listen(name,callback){listeners.set(name,callback);return()=>listeners.delete(name);},
        async invoke(name,args){
          if(name==='native_window_attach')return session;
          if(name==='native_window_client_ready'){if(holdReady)await new Promise(resolve=>readyResolvers.push(resolve));else await new Promise(resolve=>setTimeout(resolve,5));return;}
          if(name==='native_window_request'){
            if(args.command.args.lease!==lease)return {ok:false,error:'wrong lease'};
            if(args.command.operation==='close'){
              closeSnapshots.push({focusedField:document.activeElement===document.querySelector('input.sk-input'),outer:document.querySelector('.native-window-body')?.scrollTop,inner:document.querySelector('.close-scroll-inner')?.scrollTop});
              if(rejectClose){rejectClose=false;return {ok:false,error:'Synthetic close refusal'};}
              return {ok:true,value:{closed:true}};
            }
            const handler=encoder.handlers.get(args.command.args.handlerId);
            if(!handler)return {ok:false,error:'retired capability'};
            await handler(...decodeNativeEventArgs(args.command.args.values));
            return {ok:true,value:{revision}};
          }
          throw Error('Unexpected fixture command '+name);
        }
      });
      function Host(){const state=useSyncExternalStore(bridge.subscribe,bridge.getSnapshot);useEffect(()=>{bridge.connect().then(publish);return()=>bridge.dispose();},[]);return state.view?<NativeWindowSurface view={state.view} revision={state.revision} send={bridge.event} onClose={lease=>{void bridge.close(lease).catch(()=>{});}} onDisplayed={bridge.ackDisplayed} disabled={!state.ready}/>:null;}
      window.__nativeFocus={bridge,focusEvents,echo:publish,newLease,setBusy(value){busy=value;publish();},closeIntent(){listeners.get('native-window-close-intent')?.({payload:{lease}});},rejectNextClose(){rejectClose=true;},get closeSnapshots(){return closeSnapshots;},clear(targetLease=lease){listeners.get('native-window-auth-clear')?.({payload:{lease:targetLease}});},revoke(){listeners.get('native-window-revoked')?.({payload:null});},fault(){emit({type:'fault',message:'Synthetic transport failure'});},holdNextAck(){holdReady=true;},releaseAcks(){holdReady=false;for(const resolve of readyResolvers.splice(0))resolve();},get lease(){return lease;},get wireSnapshots(){return wireSnapshots;},get pendingAcks(){return readyResolvers.length;},get value(){return value;},get focusouts(){return focusouts;},get operations(){return operations;}};
      Object.assign(window.__nativeFocus,{authResponses,authSaves,setAuthPrompt(text,remember){authPromptText=text;authCanRemember=remember;authPromptId++;publish();}});
      createRoot(document.getElementById('root')).render(<Host/>);
    ` },
    bundle: true, platform: "browser", format: "esm", write: false,
    loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"development"' },
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.route("http://localhost/**", route => route.fulfill(route.request().url().endsWith("fixture.js") ? { contentType: "text/javascript", body: bundle.outputFiles[0].text } : { contentType: "text/html", body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' }));
    await page.goto("http://localhost/__native_focus__/");
    const input = page.getByRole("textbox", { name: "连续输入", exact: true });
    try { await input.waitFor({ timeout: 5000 }); } catch (error) { throw new Error(`${String(error)}; browser errors: ${JSON.stringify(errors)}`); }
    await input.click();
    const text = "same-lease-keeps-focus-0123456789";
    await input.pressSequentially(text, { delay: 4 });
    await page.waitForFunction(expected => {
      const fixture = (window as any).__nativeFocus, state = fixture.bridge.getSnapshot();
      return fixture.value === expected && state.ready && !state.updating;
    }, text);
    const first = await input.evaluate((element: HTMLInputElement) => ({ focused: document.activeElement === element, value: element.value, start: element.selectionStart, end: element.selectionEnd, focusouts: (window as any).__nativeFocus.focusouts }));
    assert.equal(first.value, text); assert.equal(first.focused, true); assert.equal(first.start, text.length); assert.equal(first.end, text.length); assert.equal(first.focusouts, 0);
    await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(3, 8));
    await input.dispatchEvent("compositionstart", { data: "中" });
    await page.evaluate(() => (window as any).__nativeFocus.echo());
    await page.waitForFunction(() => { const state = (window as any).__nativeFocus.bridge.getSnapshot(); return state.ready && !state.updating; });
    const selected = await input.evaluate((element: HTMLInputElement) => ({ focused: document.activeElement === element, start: element.selectionStart, end: element.selectionEnd, focusouts: (window as any).__nativeFocus.focusouts }));
    await input.dispatchEvent("compositionend", { data: "中" });
    assert.deepEqual(selected, { focused: true, start: 3, end: 8, focusouts: 0 });
    await page.evaluate(() => (window as any).__nativeFocus.clear());
    assert.equal(await input.inputValue(), text, "An authentication clear must not discard a non-sensitive display draft");
    const waitReady = () => page.waitForFunction(() => { const state = (window as any).__nativeFocus?.bridge.getSnapshot(); return state?.ready && !state.updating; });
    await page.goto("http://localhost/__native_focus__/?mode=auth"); await waitReady();
    const auth = page.getByLabel("认证响应", { exact: true });
    const panel=page.getByRole("dialog",{name:"隔离焦点检查",exact:true});
    const authPanelFocused = await panel.evaluate(element => document.activeElement === element);
    assert.equal(authPanelFocused, true);
    assert.deepEqual(await page.evaluate(()=>(window as any).__nativeFocus.focusEvents), ["panel"]);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.getByRole("button",{name:"提交响应"}).evaluate(el=>document.activeElement===el),true);
    await page.keyboard.press("Tab");
    assert.equal(await auth.evaluate(el=>document.activeElement===el),true);
    await page.keyboard.type("synthetic-secret");
    assert.equal(await auth.inputValue(), "synthetic-secret");
    await page.evaluate(() => { const fixture=(window as any).__nativeFocus; fixture.holdNextAck(); fixture.echo(); });
    await page.waitForFunction(() => (window as any).__nativeFocus.pendingAcks > 0);
    assert.equal(await page.getByRole("button",{name:"关闭窗口",exact:true}).count(),0);
    const revealInput=page.getByRole("button",{name:"显示输入",exact:true});
    await revealInput.focus();
    await page.evaluate(() => (window as any).__nativeFocus.releaseAcks()); await waitReady();
    const lateAckRespectedActionFocus=await revealInput.evaluate(element=>document.activeElement===element);
    assert.equal(lateAckRespectedActionFocus,true,"A delayed acknowledgement must preserve the user's valid focus choice in that lease");
    await page.evaluate(() => (window as any).__nativeFocus.newLease()); await waitReady();
    assert.equal(await panel.evaluate(element=>document.activeElement===element),true,"A replacement prompt starts at its named container");
    const authLocalClears={nativeCloseIntent:false,escape:false,external:false,revoked:false,fault:false,reconnect:false,oldLeaseIgnored:false,wireFree:false};
    const syntheticSecret="unsubmitted-local-only-synthetic-value";
    await auth.fill(syntheticSecret);await page.getByRole("button",{name:"显示输入",exact:true}).click();
    await page.evaluate(()=>(window as any).__nativeFocus.closeIntent());
    await page.waitForFunction(()=>{const input=document.querySelector('.native-authentication input') as HTMLInputElement;return input?.value.length===0&&input.type==='password';});authLocalClears.nativeCloseIntent=true;
    await auth.fill(syntheticSecret);await auth.focus();await page.keyboard.press("Escape");
    await page.waitForFunction(()=>((document.querySelector('.native-authentication input') as HTMLInputElement)?.value.length)===0);authLocalClears.escape=true;
    await auth.fill(syntheticSecret);
    await page.evaluate(()=>(window as any).__nativeFocus.setBusy(true));await waitReady();
    const closesBeforeBusyEscape=await page.evaluate(()=>(window as any).__nativeFocus.closeSnapshots.length);
    await auth.focus();await page.keyboard.press("Escape");
    assert.equal(await auth.inputValue(),syntheticSecret,"Busy Escape retains the unsubmitted authentication response");
    assert.equal(await page.evaluate(()=>(window as any).__nativeFocus.closeSnapshots.length),closesBeforeBusyEscape,"Busy Escape must not request close");
    await page.evaluate(()=>(window as any).__nativeFocus.setBusy(false));await waitReady();
    await auth.fill(syntheticSecret);const oldLease=await page.evaluate(()=>(window as any).__nativeFocus.lease);
    await page.evaluate(()=>(window as any).__nativeFocus.newLease());await waitReady();
    await page.waitForFunction(()=>((document.querySelector('.native-authentication input') as HTMLInputElement)?.value.length)===0);
    await auth.fill(syntheticSecret);
    await page.evaluate(lease=>(window as any).__nativeFocus.clear(lease),oldLease);
    assert.equal(await auth.evaluate((element:HTMLInputElement)=>element.value.length>0),true,"A late old-lease clear must not erase the new prompt's local input");authLocalClears.oldLeaseIgnored=true;
    await page.evaluate(()=>(window as any).__nativeFocus.clear());
    await page.waitForFunction(()=>((document.querySelector('.native-authentication input') as HTMLInputElement)?.value.length)===0);authLocalClears.external=true;
    await auth.fill("x".repeat(1024));await page.getByRole("button",{name:"提交响应",exact:true}).click();
    await page.getByText("响应最多 1023 个 UTF-8 字节，不能包含换行或空字符。",{exact:true}).waitFor();
    await page.evaluate(()=>(window as any).__nativeFocus.clear());
    await page.waitForFunction(()=>!document.body.textContent?.includes("响应最多 1023 个 UTF-8 字节，不能包含换行或空字符。"));
    authLocalClears.wireFree=await page.evaluate(value=>(window as any).__nativeFocus.wireSnapshots.every((wire:string)=>!wire.includes(value)),syntheticSecret);
    assert.equal(authLocalClears.wireFree,true);
    for(const failure of ["revoked","fault","reconnect"] as const){
      await page.goto("http://localhost/__native_focus__/?mode=auth");await waitReady();
      await auth.fill(syntheticSecret);
      if(failure==="revoked")await page.evaluate(()=>(window as any).__nativeFocus.revoke());
      else if(failure==="fault")await page.evaluate(()=>(window as any).__nativeFocus.fault());
      else await page.evaluate(()=>(window as any).__nativeFocus.bridge.reconnect());
      await page.waitForFunction(()=>((document.querySelector('.native-authentication input') as HTMLInputElement)?.value.length)===0);
      authLocalClears[failure]=true;
    }
    const shaFingerprint = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const authenticity = "The authenticity of host 'fixture.example (192.0.2.41)' can't be established.";
    const question = "Are you sure you want to continue connecting (yes/no/[fingerprint])? ";
    const newHostPrompt = [authenticity, `ED25519 key fingerprint is ${shaFingerprint}.`,
      "This key is not known by any other names.", question].join("\n");
    const setAuthPrompt = async (text: string, remember = false) => {
      await page.evaluate(({ text, remember }) => (window as any).__nativeFocus.setAuthPrompt(text, remember), { text, remember });
      await page.waitForFunction(text => document.querySelector(".tool-authentication-prompt")?.textContent === text, text);
      await waitReady();
    };
    // The same text in a standalone tool prompt keeps the existing private field.
    await page.goto("http://localhost/__native_focus__/?mode=auth"); await waitReady();
    await setAuthPrompt(newHostPrompt);
    assert.equal(await auth.getAttribute("type"), "password");
    assert.equal(await auth.inputValue(), "");

    await page.goto("http://localhost/__native_focus__/?mode=shared-auth"); await waitReady();
    await setAuthPrompt(newHostPrompt);
    const submitAuth = page.getByRole("button", { name: "提交响应", exact: true });
    const remember = page.getByRole("checkbox", { name: "记住密码", exact: true });
    const readResponses = () => page.evaluate(() => (window as any).__nativeFocus.authResponses);
    assert.equal(await auth.getAttribute("type"), "text");
    assert.equal(await auth.inputValue(), "yes");
    assert.equal(await page.getByRole("button", { name: "显示输入", exact: true }).count(), 0);
    assert.deepEqual(await readResponses(), []);
    await auth.fill("no");
    await page.evaluate(() => (window as any).__nativeFocus.echo()); await waitReady();
    assert.equal(await auth.inputValue(), "no");
    await submitAuth.click();
    assert.deepEqual(await readResponses(), ["no"]);
    await page.evaluate(() => (window as any).__nativeFocus.echo()); await waitReady();
    assert.equal(await auth.inputValue(), "");

    const md5Fingerprint = "MD5:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff";
    const ipPrompt = ["The authenticity of host '[2001:db8::1]:2222 ([2001:db8::1]:2222)' can't be established.",
      `RSA key fingerprint is: ${md5Fingerprint}`, "Matching host key fingerprint found in DNS.", question].join("\r\n");
    await setAuthPrompt(ipPrompt);
    assert.equal(await auth.inputValue(), "yes");
    await page.evaluate(() => (window as any).__nativeFocus.clear());
    await page.evaluate(() => (window as any).__nativeFocus.echo()); await waitReady();
    assert.equal(await auth.inputValue(), "");
    await auth.fill(md5Fingerprint);
    await auth.press("Enter");
    assert.deepEqual(await readResponses(), ["no", md5Fingerprint]);

    await setAuthPrompt(newHostPrompt);
    await page.evaluate(() => (window as any).__nativeFocus.closeIntent());
    await page.waitForFunction(() => (document.querySelector(".native-authentication input") as HTMLInputElement)?.value === "");
    await page.evaluate(() => (window as any).__nativeFocus.echo()); await waitReady();
    assert.equal(await auth.inputValue(), "");
    assert.deepEqual(await readResponses(), ["no", md5Fingerprint]);
    await setAuthPrompt(ipPrompt);
    await auth.press("Enter");
    assert.deepEqual(await readResponses(), ["no", md5Fingerprint, "yes"]);

    for (const text of ["fixture@example's password: ", "Enter passphrase for key 'fixture-id': ",
      "(fixture@example) One-time code: ", "Unknown synthetic challenge: ",
      "Please type 'yes', 'no' or the fingerprint: ", `(fixture@example) ${newHostPrompt}`,
      [authenticity, question].join("\n"),
      newHostPrompt.replace(`${authenticity}\n`, `${authenticity.slice(0, -1)}\nbut keys of different type are already known for this host.\n`),
      `WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nED25519 key fingerprint is ${shaFingerprint}.\nAre you sure you want to continue connecting (yes/no)? `]) {
      await setAuthPrompt(text);
      assert.equal(await auth.getAttribute("type"), "password", text);
      assert.equal(await auth.inputValue(), "", text);
      assert.equal(await page.getByRole("button", { name: "显示输入", exact: true }).count(), 1, text);
      assert.equal(await remember.count(), 0, text);
    }
    assert.deepEqual(await readResponses(), ["no", md5Fingerprint, "yes"]);
    await setAuthPrompt("fixture@example's password:", true);
    assert.equal(await auth.getAttribute("type"), "password");
    assert.equal(await remember.getAttribute("aria-checked"), "false");
    await remember.check();
    await page.evaluate(() => (window as any).__nativeFocus.clear());
    await page.waitForFunction(() => document.querySelector('[role="checkbox"]')?.getAttribute("aria-checked") === "false");
    await auth.fill("only-once-fixture");
    await auth.press("Enter");
    assert.deepEqual(await readResponses(), ["no", md5Fingerprint, "yes", "only-once-fixture"]);
    await setAuthPrompt("fixture@example's password: retry", true);
    await remember.check();
    await auth.fill(syntheticSecret);
    await auth.press("Enter");
    assert.deepEqual(await page.evaluate(() => (window as any).__nativeFocus.authSaves), [syntheticSecret]);
    assert.equal(await auth.inputValue(), "");
    assert.equal(await remember.getAttribute("aria-checked"), "false");
    assert.equal(await page.evaluate(secret => (window as any).__nativeFocus.wireSnapshots.every((wire: string) => !wire.includes(secret)), syntheticSecret), true);
    await page.goto("http://localhost/__native_focus__/?mode=mkdir"); await waitReady();
    const mkdirField = page.getByRole("textbox", { name: "新的远端名称", exact: true });
    assert.equal(await panel.evaluate(element => document.activeElement === element), true);
    await mkdirField.fill("existing draft"); await waitReady();
    await page.evaluate(() => (window as any).__nativeFocus.newLease()); await waitReady();
    const mkdirPanelFocused = await panel.evaluate(element => document.activeElement === element);
    assert.equal(mkdirPanelFocused, true, "An explicitly autofocus field yields to a new opening");
    // Headless Chromium can report every page focused. Exercise the explicit
    // hasFocus=false guard as a contract, rather than claim desktop activation.
    await page.evaluate(() => {
      const fixture = (window as any).__nativeFocus, originalHasFocus = document.hasFocus.bind(document), originalFocus = HTMLElement.prototype.focus;
      (document.querySelector("main") as HTMLElement).focus();
      fixture.focusAttempts = 0;
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      HTMLElement.prototype.focus = function(...args) { fixture.focusAttempts++; return originalFocus.apply(this, args); };
      fixture.restoreFocusEnvironment = () => { Object.defineProperty(document, "hasFocus", { configurable: true, value: originalHasFocus }); HTMLElement.prototype.focus = originalFocus; };
    });
    await page.evaluate(() => (window as any).__nativeFocus.newLease()); await waitReady();
    assert.equal(await page.evaluate(() => (window as any).__nativeFocus.focusAttempts), 0, "A background lease update must not call focus while document.hasFocus is false");
    await page.evaluate(() => { (window as any).__nativeFocus.restoreFocusEnvironment(); window.dispatchEvent(new Event("focus")); });
    await page.waitForFunction(() => document.activeElement?.matches("main.native-window-surface"));
    await page.goto("http://localhost/__native_focus__/?mode=details"); await waitReady();
    await page.getByRole("button", { name: "重新连接", exact: true }).focus();
    await page.keyboard.press("Enter"); await waitReady();
    const connectedButton = page.getByRole("button", { name: "断开连接", exact: true });
    await connectedButton.waitFor();
    assert.equal(await connectedButton.evaluate(element => document.activeElement === element), true, "Details must restore its own reconnect button across the new attempt lease");
    await page.keyboard.press("Space"); await waitReady();
    const reconnectButton = page.getByRole("button", { name: "重新连接", exact: true });
    await reconnectButton.waitFor();
    const detailsFocused = await reconnectButton.evaluate(element => document.activeElement === element);
    assert.equal(detailsFocused, true); assert.equal(await page.evaluate(() => (window as any).__nativeFocus.operations), 2);
    const closeFocusReopens = [];
    for (const kind of ["sftp", "forward"]) {
      await page.goto(`http://localhost/__native_focus__/?mode=${kind}`);
      await waitReady();
      await page.addStyleTag({ content: ".native-window-body { height: 240px; overflow: auto; }" });
      const field = page.getByRole("textbox", { name: "连续输入", exact: true });
      await field.fill("最后尾字");
      await waitReady();
      await page.evaluate(() => {
        const outer = document.querySelector(".native-window-body")!;
        const inner = document.querySelector(".close-scroll-inner")!;
        (window as any).__closeScrollNodes = { outer, inner };
        outer.scrollTop = 160;
        inner.scrollTop = 220;
      });
      await page.evaluate(() => {
        const fixture = (window as any).__nativeFocus;
        return fixture.bridge.close(fixture.lease);
      });
      const closing = await page.evaluate(() => (window as any).__nativeFocus.closeSnapshots.at(-1));
      assert.deepEqual(closing, { focusedField: false, outer: 160, inner: 220 });
      await page.evaluate(() => (window as any).__nativeFocus.newLease());
      await waitReady();
      assert.equal(await panel.evaluate(element=>document.activeElement===element),true);
      const reopened = await field.evaluate(element => ({
        focused: document.activeElement === element,
        value: (element as HTMLInputElement).value,
        outer: document.querySelector(".native-window-body")!.scrollTop,
        inner: document.querySelector(".close-scroll-inner")!.scrollTop,
        sameOuter: document.querySelector(".native-window-body") === (window as any).__closeScrollNodes.outer,
        sameInner: document.querySelector(".close-scroll-inner") === (window as any).__closeScrollNodes.inner,
        selected: (document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked,
        expanded: document.querySelector("details")!.open,
      }));
      assert.deepEqual(reopened, { focused: false, value: "最后尾字", outer: 160, inner: 220, sameOuter: true, sameInner: true, selected: true, expanded: true });
      await field.evaluate(element=>(element as HTMLElement).focus({preventScroll:true}));
      const refusal = await page.evaluate(async () => {
        const fixture = (window as any).__nativeFocus;
        fixture.rejectNextClose();
        try { await fixture.bridge.close(fixture.lease); }
        catch (error) { return String(error); }
      });
      assert.match(refusal!, /Synthetic close refusal/);
      assert.equal(await field.evaluate(element => document.activeElement === element), true);
      assert.equal(await page.locator(".native-window-body").evaluate(element => element.scrollTop), 160);
      closeFocusReopens.push({ kind, closing, reopened, rejectedCloseRestoredFocus: true });
    }
    assert.deepEqual(errors, []);
    await writeFile(join(output, "react-focus-result.json"), JSON.stringify({ scope: "Isolated Chromium with real React rendering, protocol and NativeWindowBridge; transport fixture, not native IPC or OS IME. Background hasFocus=false is an explicit guard contract, not OS activation evidence.", typed: first, selected, authPanelFocused, authLocalClears, busyEscapeProtected: true, lateAckRespectedActionFocus, mkdirPanelFocused, detailsFocused, backgroundHasFocusGuardContract: true, detailsKeyboardOperations: 2, closeFocusReopens, errors }, null, 2));
  } finally { await browser.close(); }
});


test("egress display flattens to primitives and routes only an owner callback", async () => {
  const sharedProtocol = {name:"egress-owner-protocol",setup(b:import("esbuild").PluginBuild) {
    b.onResolve({filter:/native-view-protocol$/}, () => ({path:pathToFileURL(modulePath).href,external:true}));
  }};
  const display = await build({entryPoints:[join(project,"src/SshEgressCheck.tsx")],bundle:true,platform:"node",format:"esm",write:false,
    plugins:[sukitPlugin,sharedProtocol],external:["react","react/*"],loader:{".css":"empty"}});
  const file = join(output,"egress-display.mjs"); await writeFile(file,display.outputFiles[0].text);
  const {SshEgressCheck} = await import(pathToFileURL(file).href);
  assert.equal(protocol.nativeViewComponents.SshEgressCheck, undefined);
  let checks = 0;
  const encoder = createViewEncoder();
  const props = {busy:false,error:"",report:null,disabled:false,dirty:false,onCheck:()=>{checks++;}};
  const view = encoder.encodeView({tree:SshEgressCheck(props)});
  const find = (node:any):any => node?.type === "Button" && node.props?.children === "核验双端出口 IP" ? node
    : Array.isArray(node) ? node.map(find).find(Boolean) : node && typeof node === "object" ? Object.values(node).map(find).find(Boolean) : null;
  const id = find(view.tree).props.onClick.id;
  encoder.handlers.get(id)(); assert.equal(checks,1);
  assert.throws(()=>encoder.handlers.get(id)("untrusted payload"));
  assert.doesNotMatch(JSON.stringify(view.tree), /SshEgressCheck/);
  const report = {builtin:{ip:"203.0.113.9",elapsedMs:1,error:null},system:{ip:"203.0.113.9",elapsedMs:2,error:null},matches:true,command:"ufw allow from 203.0.113.9/32 to any port 22 proto tcp"};
  assert.match(JSON.stringify(encoder.encodeView({tree:SshEgressCheck({...props,report})}).tree), /100% 一致/);
  const busy = encoder.encodeView({tree:SshEgressCheck({...props,busy:true})});
  assert.equal(find(busy.tree).props.onClick, null);
  assert.equal(encoder.handlers.has(id), false);
});
