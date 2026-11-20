import type { Host } from "./hosts";
import type { ToolJobManager } from "./tool-runtime";
import type { RemoteShellExecute } from "./shell-installation";

export function createShellExecutor({ tools, host, commonKeyPath, expectedConfigRevision, expectedSecurityContext, isCurrent, subscribe, powerShellExecutable = "pwsh" }: {
  tools: ToolJobManager;
  host: Host;
  commonKeyPath: string | null;
  expectedConfigRevision?: string;
  expectedSecurityContext?: string;
  isCurrent(): boolean;
  subscribe(listener: () => void): () => void;
  powerShellExecutable?: "pwsh" | "powershell";
}): RemoteShellExecute {
  const executeOnce = (script: string, shell: "posix" | "powershell", launcher: "pwsh" | "powershell") => new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
    if (!isCurrent()) { reject(new Error("Shell 操作绑定的连接尝试已失效，请重新选择。")); return; }
    const id = crypto.randomUUID();
    const decoders = { stdout: new TextDecoder("utf-8", { fatal: true }), stderr: new TextDecoder("utf-8") };
    const output = { stdout: "", stderr: "" };
    let bytes = 0, settled = false;
    let unsubscribe = () => {};
    const timer = setTimeout(() => { tools.cancel(id); finish(new Error("Shell 操作等待超时，请核对远端配置和备份后重新读取。")); }, 65_000);
    function finish(error?: Error, exitCode: number | null = null) {
      if (settled) return;
      settled = true; clearTimeout(timer); unsubscribe();
      if (error) reject(error); else resolve({ ...output, exitCode });
    }
    unsubscribe = subscribe(() => {
      if (!isCurrent()) { tools.cancel(id); finish(new Error("连接尝试已变化，Shell 操作已停止。修改结果需核对远端配置和备份。")); }
    });
    const encodedScript = shell === "powershell" ? encodePowerShell(script) : "";
    const command = shell === "powershell" ? `${launcher} -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encodedScript}` : `sh -c '${script.replaceAll("'", `'"'"'`)}'`;
    try {
      // The monitor transport path streams stdout to this consumer without
      // retaining profile contents in the shared tool diagnostic snapshots.
      tools.startExec(host, commonKeyPath, { id, owner: "monitor", label: "Shell 集成管理", command, timeoutMs: 60_000,
        expectedConfigRevision, expectedSecurityContext, onEvent: event => {
          if (settled) return;
          if (event.type === "output") {
            bytes += event.data.length;
            if (bytes > 6 * 1024 * 1024) { tools.cancel(id); finish(new Error("远端 Shell 配置响应超过 6 MiB，操作已停止。")); return; }
            try { output[event.stream] += decoders[event.stream].decode(new Uint8Array(event.data), { stream: true }); }
            catch { tools.cancel(id); finish(new Error("远端 Shell 配置不是有效 UTF-8，原配置保留。")); }
          } else if (event.type === "finished") {
            try {
              output.stdout += decoders.stdout.decode(); output.stderr += decoders.stderr.decode();
              if (!isCurrent()) throw new Error("连接尝试已变化，Shell 操作回执已失效。");
              if (event.reason !== "completed") throw new Error(event.message || "Shell 操作未完成，请核对远端配置和备份。");
              finish(undefined, event.exitCode);
            } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
          }
        } });
    } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
  return async (script, shell) => {
    const result = await executeOnce(script, shell, powerShellExecutable);
    const missingLauncher = result.exitCode !== 0
      && /(?:pwsh|powershell)(?:\.exe)?[\s'":]*(?:is not recognized|was not found|: command not found|: not found)/iu.test(result.stderr);
    if (shell === "powershell" && missingLauncher) {
      powerShellExecutable = powerShellExecutable === "pwsh" ? "powershell" : "pwsh";
      return executeOnce(script, shell, powerShellExecutable);
    }
    return result;
  };
}

function encodePowerShell(script: string): string {
  let bytes = "";
  for (let index = 0; index < script.length; index++) {
    const code = script.charCodeAt(index);
    bytes += String.fromCharCode(code & 255, code >>> 8);
  }
  return btoa(bytes);
}
