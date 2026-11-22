import assert from "node:assert/strict";
import test from "node:test";
import {
  parseAssistantMarkdownBlocks,
  parseAssistantMarkdownInline,
} from "../src/assistant-markdown.ts";

test("parseAssistantMarkdownBlocks parses GFM tables with alignments, inline code pipes, escaped pipes, and row padding", () => {
  const input = [
    "| 检查指标 | 采样命令 | 当前值 | 状态 |",
    "| :--- | --- | ---: | :---: |",
    "| 监听队列 | `ss -lnt | grep :8080` | 128 | 告警 |",
    "| 转义竖线 | a \\| b | 4096 |",
    "| 多余列裁剪 | `nstat` | 0 | 正常 | 忽略列 |",
  ].join("\n");

  const blocks = parseAssistantMarkdownBlocks(input);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0], {
    kind: "table",
    headers: ["检查指标", "采样命令", "当前值", "状态"],
    alignments: ["left", "left", "right", "center"],
    rows: [
      ["监听队列", "`ss -lnt | grep :8080`", "128", "告警"],
      ["转义竖线", "a | b", "4096", ""],
      ["多余列裁剪", "`nstat`", "0", "正常"],
    ],
  });

  // Ordinary single-line pipe without valid delimiter row stays a paragraph
  const nonTable = parseAssistantMarkdownBlocks("命令示例：ps aux | grep nginx\n下一行说明");
  assert.deepEqual(nonTable, [
    { kind: "paragraph", text: "命令示例：ps aux | grep nginx\n下一行说明" },
  ]);
});

test("parseAssistantMarkdownBlocks parses blockquotes, thematic breaks, headings, and unclosed streaming fences", () => {
  const input = [
    "## 核心结论 ###",
    "",
    "> **注意**：生产变更前先在灰度节点验证。",
    "> - 备份原配置",
    "",
    "---",
    "",
    "说明段落第一行",
    "***",
    "___",
    "",
    "```bash info-extra",
    "sysctl -n net.core.somaxconn",
  ].join("\n");

  const blocks = parseAssistantMarkdownBlocks(input);
  assert.equal(blocks.length, 7);
  assert.deepEqual(blocks[0], { kind: "heading", text: "核心结论", level: 2 });
  assert.deepEqual(blocks[1], {
    kind: "blockquote",
    blocks: [
      { kind: "paragraph", text: "**注意**：生产变更前先在灰度节点验证。" },
      {
        kind: "list",
        ordered: false,
        items: [{ text: "备份原配置", children: [] }],
      },
    ],
  });
  assert.deepEqual(blocks[2], { kind: "hr" });
  assert.deepEqual(blocks[3], { kind: "paragraph", text: "说明段落第一行" });
  assert.deepEqual(blocks[4], { kind: "hr" });
  assert.deepEqual(blocks[5], { kind: "hr" });
  assert.deepEqual(blocks[6], {
    kind: "code",
    language: "bash",
    closed: false,
    text: "sysctl -n net.core.somaxconn",
  });
});

test("parseAssistantMarkdownBlocks supports two-level nested lists across ordered and unordered items", () => {
  const input = [
    "1. 检查网关监听状态",
    "   - 核查 `:80` 端口",
    "   - 核查 `:8080` 上游",
    "2. 调整内核连接队列",
    "    1. 调高 `somaxconn`",
    "    2. 重载 `sysctl --system`",
  ].join("\n");

  const blocks = parseAssistantMarkdownBlocks(input);
  assert.deepEqual(blocks, [
    {
      kind: "list",
      ordered: true,
      start: 1,
      items: [
        {
          text: "检查网关监听状态",
          children: [
            {
              ordered: false,
              items: ["核查 `:80` 端口", "核查 `:8080` 上游"],
            },
          ],
        },
        {
          text: "调整内核连接队列",
          children: [
            {
              ordered: true,
              start: 1,
              items: ["调高 `somaxconn`", "重载 `sysctl --system`"],
            },
          ],
        },
      ],
    },
  ]);
});

test("parseAssistantMarkdownInline handles code, bold-italic, bold, italic, strikethrough, and keeps raw HTML inert", () => {
  const inlineTokens = parseAssistantMarkdownInline(
    "<img src=fixture-inert> 含 `raw *code* ~~keep~~`、***紧急告警***、**重点 `8080` 端口**、~~旧默认值 128~~ 与 *建议值*",
  );

  assert.deepEqual(inlineTokens, [
    { kind: "text", text: "<img src=fixture-inert> 含 " },
    { kind: "code", text: "raw *code* ~~keep~~" },
    { kind: "text", text: "、" },
    { kind: "bold_italic", children: [{ kind: "text", text: "紧急告警" }] },
    { kind: "text", text: "、" },
    {
      kind: "bold",
      children: [
        { kind: "text", text: "重点 " },
        { kind: "code", text: "8080" },
        { kind: "text", text: " 端口" },
      ],
    },
    { kind: "text", text: "、" },
    { kind: "strike", children: [{ kind: "text", text: "旧默认值 128" }] },
    { kind: "text", text: " 与 " },
    { kind: "italic", children: [{ kind: "text", text: "建议值" }] },
  ]);

  // Spaced arithmetic or shell globs do not falsely trigger emphasis
  assert.deepEqual(parseAssistantMarkdownInline("2 * 3 * 4 && ls *.log *.gz"), [
    { kind: "text", text: "2 * 3 * 4 && ls *.log *.gz" },
  ]);
});

test("parseAssistantMarkdownInline preserves asterisk-containing code inside italic, trailing code inside emphasis, and single-char spans", () => {
  assert.deepEqual(
    parseAssistantMarkdownInline("*检查 `/var/log/*.log` 路径* 与 **`somaxconn`**"),
    [
      {
        kind: "italic",
        children: [
          { kind: "text", text: "检查 " },
          { kind: "code", text: "/var/log/*.log" },
          { kind: "text", text: " 路径" },
        ],
      },
      { kind: "text", text: " 与 " },
      {
        kind: "bold",
        children: [{ kind: "code", text: "somaxconn" }],
      },
    ],
  );

  assert.deepEqual(
    parseAssistantMarkdownInline("***w*** **x** *y* ~~z~~"),
    [
      { kind: "bold_italic", children: [{ kind: "text", text: "w" }] },
      { kind: "text", text: " " },
      { kind: "bold", children: [{ kind: "text", text: "x" }] },
      { kind: "text", text: " " },
      { kind: "italic", children: [{ kind: "text", text: "y" }] },
      { kind: "text", text: " " },
      { kind: "strike", children: [{ kind: "text", text: "z" }] },
    ],
  );
});

test("parseAssistantMarkdownInline and parseAssistantMarkdownBlocks run in linear time on unclosed streaming emphasis with 35+ code spans", () => {
  const repeatedFlags = Array.from({ length: 38 }, (_, i) => `\`--flag-${i}=1\``).join(" ");
  const start = performance.now();
  for (const opener of ["***", "**", "~~", "*"]) {
    const tokens = parseAssistantMarkdownInline(`${opener}未闭合流式片段 ${repeatedFlags} 尾部无闭合`);
    assert.ok(tokens.some(tok => tok.kind === "code" && tok.text === "--flag-0=1"));
    assert.ok(tokens.some(tok => tok.kind === "code" && tok.text === "--flag-37=1"));
  }
  const longBadDelimiter = `| colA | colB |\n| ${"--- ".repeat(2_000)}invalid`;
  const blocks = parseAssistantMarkdownBlocks(longBadDelimiter);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "paragraph");
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 50, `expected linear < 50ms, took ${elapsedMs.toFixed(2)}ms`);
});
