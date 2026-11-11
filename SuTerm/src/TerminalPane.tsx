import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { Host } from "./hosts";
import { ackSsh, connectSsh, disconnectSsh, resizeSsh, writeSsh, type SshStatus } from "./ssh";

interface TerminalPaneProps {
  sessionId: string;
  host: Host;
  visible: boolean;
  enabled: boolean;
  attempt: number;
  commonKeyPath: string | null;
  onStatusChange: (status: SshStatus, message?: string) => void;
  onFocus: () => void;
  inputRequest?: { id: string; text: string };
}

interface TerminalRuntime {
  terminal: Terminal;
  fit: () => void;
  send?: (data: string) => void;
  resized?: () => void;
}

function messageText(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
}

export function TerminalPane(props: TerminalPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const liveProps = useRef(props);
  liveProps.current = props;
  const runtime = useRef<TerminalRuntime | null>(null);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const terminal = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace',
      fontSize: 14,
      lineHeight: 1.55,
      scrollback: 3000,
      reflowCursorLine: true,
      cursorBlink: true,
      cursorStyle: "bar",
      disableStdin: true,
      theme: {
        background: "#14171c",
        foreground: "#d5dbe6",
        cursor: "#91b4fa",
        selectionBackground: "#91b4fa38",
        selectionInactiveBackground: "#91b4fa1c",
        black: "#14171c",
        red: "#e58989",
        green: "#8ec599",
        yellow: "#d8bb83",
        blue: "#91b4fa",
        magenta: "#bea5e4",
        cyan: "#8cc4ce",
        white: "#d5dbe6",
        brightBlack: "#a0adbf",
        brightRed: "#f0a5a5",
        brightGreen: "#a7d7b0",
        brightYellow: "#e6ce9f",
        brightBlue: "#b3cbff",
        brightMagenta: "#d3bbf5",
        brightCyan: "#a8dce4",
        brightWhite: "#eef2f8",
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(element);
    terminal.textarea?.setAttribute("aria-label", `${liveProps.current.host.name} SSH 终端`);
    let disposed = false;
    let fitFrame = 0;
    let selectionFrame = 0;
    let selecting = false;
    let columnSelection = false;
    const pane: TerminalRuntime = {
      terminal,
      fit: () => {
        cancelAnimationFrame(fitFrame);
        fitFrame = requestAnimationFrame(() => {
          const bounds = element.getBoundingClientRect();
          if (disposed || bounds.width <= 0 || bounds.height <= 0) return;
          fitAddon.fit();
          pane.resized?.();
        });
      },
    };
    runtime.current = pane;

    const trimSelection = () => {
      if (disposed || !terminal.hasSelection() || columnSelection) return;
      const range = terminal.getSelectionPosition();
      if (!range) return;
      const buffer = terminal.buffer.active;
      let lastRow = buffer.length - 1;
      let endColumn = 0;
      while (lastRow >= 0) {
        const line = buffer.getLine(lastRow);
        for (let column = (line?.length ?? 0) - 1; column >= 0; column--) {
          const cell = line?.getCell(column);
          if (cell?.getChars()) {
            endColumn = column + Math.max(cell.getWidth(), 1);
            break;
          }
        }
        if (endColumn) break;
        lastRow--;
      }
      if (range.start.y > lastRow || (range.start.y === lastRow && range.start.x >= endColumn)) {
        terminal.clearSelection();
      } else if (range.end.y > lastRow || (range.end.y === lastRow && range.end.x > endColumn)) {
        terminal.select(range.start.x, range.start.y, (lastRow - range.start.y) * terminal.cols + endColumn - range.start.x);
      }
    };
    const beginSelection = (event: MouseEvent) => {
      if (event.button !== 0) return;
      selecting = true;
      columnSelection = event.altKey;
    };
    const endSelection = () => {
      if (!selecting) return;
      selecting = false;
      cancelAnimationFrame(selectionFrame);
      selectionFrame = requestAnimationFrame(trimSelection);
    };
    const clearOutsideSelection = (event: PointerEvent) => {
      if (event.button === 0 && event.target instanceof Node && !element.contains(event.target)) {
        terminal.clearSelection();
      }
    };
    terminal.attachCustomKeyEventHandler((event) => {
      const copy = event.key.toLowerCase() === "c" && (event.ctrlKey || event.metaKey)
        && !event.altKey && !event.shiftKey;
      return !(copy && terminal.hasSelection());
    });
    const input = terminal.onData((data) => {
      terminal.clearSelection();
      pane.send?.(data);
    });
    const focus = () => liveProps.current.onFocus();
    element.addEventListener("focusin", focus);
    element.addEventListener("mousedown", beginSelection, true);
    element.ownerDocument.addEventListener("mouseup", endSelection);
    element.ownerDocument.addEventListener("pointerdown", clearOutsideSelection, true);
    const observer = new ResizeObserver(pane.fit);
    observer.observe(element);
    pane.fit();

    return () => {
      disposed = true;
      cancelAnimationFrame(fitFrame);
      cancelAnimationFrame(selectionFrame);
      observer.disconnect();
      element.removeEventListener("focusin", focus);
      element.removeEventListener("mousedown", beginSelection, true);
      element.ownerDocument.removeEventListener("mouseup", endSelection);
      element.ownerDocument.removeEventListener("pointerdown", clearOutsideSelection, true);
      input.dispose();
      runtime.current = null;
      terminal.dispose();
    };
  }, [props.sessionId]);

  useEffect(() => {
    const pane = runtime.current;
    if (!pane || !props.enabled) return;
    const backendId = `${props.sessionId}-${crypto.randomUUID()}`;
    // Each attempt retains its own host/key snapshot and transport identity.
    const { host, commonKeyPath, onStatusChange, attempt } = liveProps.current;
    const decoder = new TextDecoder();
    let disposed = false;
    let ended = false;
    let writable = true;
    let writeQueue = Promise.resolve();
    let resizeQueue = Promise.resolve();
    const report = (status: SshStatus, message?: string) => {
      if (disposed || ended || !liveProps.current.enabled || liveProps.current.attempt !== attempt) return;
      ended = status === "disconnected" || status === "error";
      writable = !ended;
      pane.terminal.options.disableStdin = ended;
      onStatusChange(status, message);
      if (message && ended) pane.terminal.writeln(`\r\n[${messageText(message)}]`);
    };
    const fail = (error: unknown) => {
      report("error", messageText(error));
      void disconnectSsh(backendId).catch(() => undefined);
    };
    pane.terminal.clearSelection();
    pane.terminal.options.disableStdin = false;
    pane.terminal.textarea?.setAttribute("aria-label", `${host.name} SSH 终端`);
    // A lost vim/tmux session may leave alternate-screen, mouse or paste modes
    // active. Restore normal terminal modes while retaining the scrollback.
    pane.terminal.write("\u0018\u001b[?1049l\u001b[?1000;1002;1003;1004;1005;1006;1015;1016l\u001b[!p");
    pane.terminal.writeln(`\r\n[正在连接 ${messageText(host.user)}@${messageText(host.address)}:${host.port}]`);
    report("connecting");
    const started = connectSsh({
      sessionId: backendId,
      host: { ...host },
      commonKeyPath,
      cols: pane.terminal.cols,
      rows: pane.terminal.rows,
      onEvent: (event) => {
        if (disposed) return;
        if (event.type === "data") {
          const text = decoder.decode(new Uint8Array(event.data), { stream: true });
          pane.terminal.write(text, () => {
            if (disposed || ended || !liveProps.current.enabled
              || liveProps.current.attempt !== attempt || event.sequence === undefined) return;
            // Release the native output window only after xterm parses this
            // chunk, including empty text from a split UTF-8 code point.
            void ackSsh(backendId, event.sequence).catch((error: unknown) => {
              if (!disposed && !ended) fail(error);
            });
          });
        } else {
          if (event.status === "error" || event.status === "disconnected") {
            const tail = decoder.decode();
            if (tail) pane.terminal.write(tail);
          }
          report(event.status, event.message);
        }
      },
    });
    void started.then(() => {
      if (disposed) return disconnectSsh(backendId);
      pane.resized?.();
    }).catch((error: unknown) => {
      if (!disposed) fail(error);
    });

    pane.send = (data) => {
      if (!writable || disposed) return;
      // Serialize input so paste and subsequent keystrokes reach SSH in order.
      writeQueue = writeQueue.then(async () => {
        await started;
        let offset = 0;
        while (offset < data.length && !disposed && writable) {
          let end = Math.min(offset + 16384, data.length);
          const lastUnit = data.charCodeAt(end - 1);
          if (end < data.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--;
          await writeSsh(backendId, data.slice(offset, end));
          offset = end;
        }
      }).catch((error: unknown) => {
        if (!disposed) fail(error);
      });
    };
    pane.resized = () => {
      const { cols, rows } = pane.terminal;
      resizeQueue = resizeQueue.then(async () => {
        await started;
        if (!disposed && !ended) await resizeSsh(backendId, cols, rows);
      }).catch((error: unknown) => {
        if (!disposed && !ended) fail(error);
      });
    };
    pane.fit();

    return () => {
      disposed = true;
      writable = false;
      pane.send = undefined;
      pane.resized = undefined;
      pane.terminal.options.disableStdin = true;
      // The second cleanup handles a connect invocation still starting up.
      void disconnectSsh(backendId).catch(() => undefined);
      void started.then(() => disconnectSsh(backendId)).catch(() => undefined);
    };
  }, [props.sessionId, props.attempt, props.enabled]);

  useEffect(() => {
    if (props.visible) runtime.current?.fit();
    else runtime.current?.terminal.clearSelection();
  }, [props.visible]);

  useEffect(() => {
    if (!props.inputRequest) return;
    const pane = runtime.current;
    if (!pane) return;
    // Snippets insert text at the remote cursor. Execution requires Enter.
    const text = props.inputRequest.text.replace(/[\r\n\u0000-\u001f\u007f]/gu, "");
    pane.send?.(text);
    pane.terminal.focus();
  }, [props.inputRequest?.id]);

  return (
    <div
      className="terminal-emulator"
      ref={container}
      role="group"
      aria-label={`${props.host.name} SSH 终端`}
      data-session-id={props.sessionId}
      style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden", height: "100%" }}
    />
  );
}
