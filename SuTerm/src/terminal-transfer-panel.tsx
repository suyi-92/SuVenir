import { useSyncExternalStore } from "react";
import { Button } from "@sukit/primitives";
import type { TerminalTransferController } from "./terminal-transfer";

export function TerminalTransferPanel({
  controller,
  onCommand,
}: {
  controller: TerminalTransferController;
  onCommand: (command: string) => void;
}) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const busy = controller.isTransferring();
  return (
    <section className="terminal-transfer-panel" aria-label="终端文件传输">
      <div className="terminal-transfer-actions">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => onCommand("trz\r")}
        >
          trzsz 上传文件
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => onCommand("trz -d\r")}
        >
          trzsz 上传目录
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => onCommand("rz\r")}
        >
          ZMODEM 上传批次
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!busy}
          onClick={() => {
            void controller.cancel();
          }}
        >
          取消传输
        </Button>
      </div>
      <label>
        下载重名处理{" "}
        <select
          disabled={busy}
          value={controller.getConflictPolicy()}
          onChange={(event) =>
            controller.setConflictPolicy(
              event.target.value as "fail" | "rename",
            )
          }
        >
          <option value="rename">自动另存</option>
          <option value="fail">停止并核实</option>
        </select>
      </label>
      <p>下载时在远端运行 tsz 或 sz。文件与目录由系统选择器授权。</p>
      <p role="status">
        {state.message ||
          (busy
            ? `${state.protocol} ${state.direction === "upload" ? "上传" : "下载"} ${state.fileName}`
            : "等待远端文件协议。")}
      </p>
      {busy && state.size > 0 && (
        <progress
          max={state.size}
          value={state.bytes}
          aria-label={`${state.fileName} 传输进度`}
        />
      )}
      {state.fileName && (
        <p>
          {state.fileName} · {state.bytes.toLocaleString()} /{" "}
          {state.size.toLocaleString()} 字节
        </p>
      )}
      {state.completed.length > 0 && (
        <details>
          <summary>已完成 {state.completed.length} 项</summary>
          <ul>
            {state.completed.map((name, index) => (
              <li key={`${name}-${index}`}>{name}</li>
            ))}
          </ul>
        </details>
      )}
      {state.evidence.some((item) => item.residual) && (
        <details open>
          <summary>需要核实的残片</summary>
          <ul>
            {state.evidence
              .filter((item) => item.residual)
              .map((item, index) => (
                <li key={`${item.name}-${index}`}>
                  {item.name} · {item.bytes.toLocaleString()} 字节 ·{" "}
                  {item.residual}
                </li>
              ))}
          </ul>
        </details>
      )}
    </section>
  );
}
