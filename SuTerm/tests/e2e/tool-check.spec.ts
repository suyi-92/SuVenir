import { expect, test, type Page } from "@playwright/test";
import {
  chooseApplicationAction,
  emitSsh,
  installSshMock,
  sshCalls,
} from "./ssh-fixture";

const host = {
  id: "tool-host",
  name: "工具测试主机",
  address: "192.0.2.12",
  port: 22,
  user: "tester",
  group: "测试",
  note: "",
};
const other = { ...host, id: "other-tool-host", name: "另一工具主机" };

async function seed(page: Page) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(
    (hosts) => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)),
    [host, other],
  );
  await page.reload();
  await chooseApplicationAction(page, "工具连接检查");
}

async function start(page: Page, name = host.name) {
  const dialog = page.getByRole("dialog", {
    name: "工具连接检查",
    exact: true,
  });
  await dialog.getByRole("combobox", { name: "检查主机", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await dialog.getByRole("button", { name: "开始检查", exact: true }).click();
  const calls = await sshCalls(page, "tool_start");
  return calls.at(-1)!.args.request.jobId as string;
}

async function output(
  page: Page,
  id: string,
  data: number[],
  sequence: number,
  stream = "stdout",
) {
  await emitSsh(page, id, { type: "output", stream, data, sequence });
}

test("normal entry keeps the tool separate from terminals and requires the complete stdout marker", async ({
  page,
}) => {
  await seed(page);
  const id = await start(page);
  expect((await sshCalls(page, "tool_start"))[0].args.request).toMatchObject({
    host,
    command: "echo SUTERM_TOOL_OK",
    timeoutMs: 60000,
    outputBudget: 65536,
  });
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await output(page, id, Array.from(new TextEncoder().encode("SUTERM_")), 1);
  await output(page, id, Array.from(new TextEncoder().encode("TOOL_OK\n")), 2);
  await emitSsh(page, id, {
    type: "finished",
    reason: "completed",
    exitCode: 0,
    message: "远程命令已结束",
  });
  await expect(
    page.getByText("检查成功 · 客户端退出码 0", { exact: true }),
  ).toBeVisible();
  expect(await sshCalls(page, "tool_ack")).toHaveLength(2);
});

test("zero exit without the marker and exit 255 preserve their evidence", async ({
  page,
}) => {
  await seed(page);
  let id = await start(page);
  await emitSsh(page, id, {
    type: "finished",
    reason: "completed",
    exitCode: 0,
    message: "远程命令已结束",
  });
  await expect(
    page.getByRole("dialog", { name: "工具连接检查" }).getByText("客户端退出码 0 · 未收到检查标记", { exact: true }),
  ).toBeVisible();
  id = await start(page, other.name);
  await emitSsh(page, id, {
    type: "finished",
    reason: "completed",
    exitCode: 255,
    message: "远程命令已结束",
  });
  await expect(
    page.getByRole("dialog", { name: "工具连接检查" }).getByText(/客户端退出码 255 · 失败原因待确定/u),
  ).toBeVisible();
});

test("queued prompts keep their job identity and reset response and visibility", async ({
  page,
}) => {
  await seed(page);
  const first = await start(page);
  const second = await start(page, other.name);
  await emitSsh(page, first, {
    type: "prompt",
    id: "first-prompt",
    text: "Password for the first tool",
  });
  await emitSsh(page, second, {
    type: "prompt",
    id: "second-prompt",
    text: "Fingerprint\nType yes or no",
  });
  let authentication = page.getByRole("dialog", {
    name: "工具 SSH 认证",
    exact: true,
  });
  await expect(authentication).toContainText(host.name);
  const response = authentication.getByLabel("认证响应", { exact: true });
  await expect(authentication).toBeFocused();
  await response.fill("密码-😀");
  await authentication
    .getByRole("button", { name: "显示输入", exact: true })
    .click();
  await expect(response).toHaveAttribute("type", "text");
  await authentication
    .getByRole("button", { name: "提交响应", exact: true })
    .click();
  authentication = page.getByRole("dialog", {
    name: "工具 SSH 认证",
    exact: true,
  });
  await expect(authentication).toContainText(other.name);
  await expect(
    authentication.getByLabel("认证响应", { exact: true }),
  ).toHaveValue("");
  await expect(
    authentication.getByLabel("认证响应", { exact: true }),
  ).toHaveAttribute("type", "password");
  expect((await sshCalls(page, "tool_respond"))[0].args).toEqual({
    jobId: first,
    promptId: "first-prompt",
    response: "密码-😀",
  });
  await authentication
    .getByRole("button", { name: "取消此工具作业", exact: true })
    .click();
  await expect(authentication).not.toBeVisible();
  expect(
    (await sshCalls(page, "tool_cancel")).some(
      (call) => call.args.jobId === second,
    ),
  ).toBeTruthy();
});

test("bounded output decodes split UTF-8 and keeps cancellation usable", async ({
  page,
}) => {
  await seed(page);
  const id = await start(page);
  await output(page, id, [0xe4], 1);
  await output(page, id, [0xb8, 0xad, 0xff], 2);
  await expect(
    page.getByLabel(`${host.name} 工具输出`, { exact: true }),
  ).toContainText("中�");
  for (let sequence = 3; sequence < 10; sequence++) {
    await output(
      page,
      id,
      Array(16000).fill(65),
      sequence,
      sequence % 2 ? "stdout" : "stderr",
    );
  }
  await expect(page.getByText(/较早输出已截断/u)).toBeVisible();
  const text = await page
    .getByLabel(`${host.name} 工具输出`, { exact: true })
    .textContent();
  expect(text!.length).toBeLessThanOrEqual(65536);
  await page
    .getByRole("button", { name: `取消 ${host.name} 工具检查`, exact: true })
    .click();
  await expect(page.getByText("工具作业已取消", { exact: true })).toBeVisible();
});

test("closing the tool revokes prompts and late events without closing terminals", async ({
  page,
}) => {
  await seed(page);
  const id = await start(page);
  await page.getByRole("button", { name: "关闭工具检查", exact: true }).click();
  await emitSsh(page, id, {
    type: "prompt",
    id: "late",
    text: "Expired password prompt",
  });
  await expect(
    page.getByRole("dialog", { name: "工具 SSH 认证", exact: true }),
  ).toHaveCount(0);
  expect(
    (await sshCalls(page, "tool_cancel")).some(
      (call) => call.args.jobId === id,
    ),
  ).toBeTruthy();
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("closing a terminal preserves a running tool and pagehide cancels it", async ({
  page,
}) => {
  await seed(page);
  // Close the idle tool, open a terminal, then start an independent tool job.
  await page.getByRole("button", { name: "关闭工具检查", exact: true }).click();
  // Start another tool after opening a terminal, then close that terminal through its normal action.
  await page
    .getByRole("button", { name: `打开 ${host.name} 终端`, exact: true })
    .click();
  await chooseApplicationAction(page, "工具连接检查");
  const active = await start(page);
  await page.locator(".session-tab-close button").click();
  await expect(page.locator(".session-pane")).toHaveCount(0);
  await expect
    .poll(async () => (await sshCalls(page, "ssh_disconnect")).length)
    .toBeGreaterThan(0);
  expect(
    (await sshCalls(page, "tool_cancel")).filter(
      (call) => call.args.jobId === active,
    ),
  ).toHaveLength(0);
  await emitSsh(page, active, {
    type: "output",
    stream: "stdout",
    data: [65],
    sequence: 1,
  });
  await expect(
    page.getByLabel(`${host.name} 工具输出`, { exact: true }).last(),
  ).toContainText("A");
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: false }),
    ),
  );
  expect(
    (await sshCalls(page, "tool_cancel")).some(
      (call) => call.args.jobId === active,
    ),
  ).toBeTruthy();
});
