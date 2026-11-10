import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  displayDirectory,
  initialDemoState,
  runDemoCommand,
  terminalText,
} from "./terminal-demo";
import type { DemoHost } from "./terminal-demo";

interface TerminalPaneProps {
  sessionId: string;
  host: DemoHost;
  visible: boolean;
  connected: boolean;
  onFocus: () => void;
  onPathChange?: (path: string) => void;
  inputRequest?: { id: string; text: string };
}

const colors = {
  reset: "\u001b[0m",
  muted: "\u001b[38;2;160;173;191m",
  green: "\u001b[38;2;142;197;153m",
  blue: "\u001b[38;2;145;180;250m",
};

export function TerminalPane(props: TerminalPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const liveProps = useRef(props);
  liveProps.current = props;
  const runtime = useRef<{
    terminal: Terminal;
    fit: () => void;
    setConnected: (connected: boolean, nextHost: DemoHost) => void;
    setInput: (text: string) => void;
  } | null>(null);

  useEffect(() => {
    if (!container.current) return;
    // Keep the connection snapshot until an explicit reconnect, while retaining
    // this terminal instance and its existing output across reconnects.
    let host = { ...liveProps.current.host };
    const terminal = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace',
      fontSize: 14,
      lineHeight: 1.55,
      scrollback: 3000,
      convertEol: true,
      cursorBlink: true,
      cursorStyle: "bar",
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
    terminal.open(container.current);
    terminal.textarea?.setAttribute(
      "aria-label",
      `${terminalText(host.name)} 演示终端`,
    );
    terminal.options.disableStdin = !liveProps.current.connected;

    let state = initialDemoState(host);
    let input = "";
    let history: string[] = [];
    let historyIndex = 0;
    let historyDraft = "";
    let isConnected = liveProps.current.connected;
    let disposed = false;
    let fitFrame = 0;
    let selectionFrame = 0;
    let selecting = false;
    let columnSelection = false;

    const trimSelection = () => {
      if (disposed || !terminal.hasSelection()) return;
      // Keep blank lines inside output, while excluding unused viewport rows.
      const range = terminal.getSelectionPosition();
      if (!range) return;
      const buffer = terminal.buffer.active;
      let lastRow = buffer.length - 1;
      let endColumn = 0;
      while (lastRow >= 0) {
        const line = buffer.getLine(lastRow);
        for (let column = (line?.length ?? 0) - 1; column >= 0; column--) {
          const cell = line?.getCell(column);
          // An explicitly written space has chars; an unused buffer cell does not.
          if (cell?.getChars()) {
            endColumn = column + Math.max(cell.getWidth(), 1);
            break;
          }
        }
        if (endColumn) break;
        lastRow--;
      }
      if (
        range.start.y > lastRow ||
        (range.start.y === lastRow && range.start.x >= endColumn)
      ) {
        terminal.clearSelection();
        return;
      }
      if (
        columnSelection ||
        range.end.y < lastRow ||
        (range.end.y === lastRow && range.end.x <= endColumn)
      )
        return;
      const length =
        (lastRow - range.start.y) * terminal.cols + endColumn - range.start.x;
      terminal.select(range.start.x, range.start.y, length);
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
      if (
        event.button === 0 &&
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      ) {
        terminal.clearSelection();
      }
    };
    terminal.attachCustomKeyEventHandler((event) => {
      const copy =
        event.key.toLowerCase() === "c" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey;
      // Selected text uses xterm's native clipboard event. With no selection,
      // Ctrl+C continues through the terminal input path as an interrupt.
      return !(copy && terminal.hasSelection());
    });

    const prompt = () =>
      `${colors.green}${terminalText(host.user)}@${terminalText(host.name)}${colors.reset} ${colors.blue}${displayDirectory(state.directory, host)}${colors.reset} $ `;
    // Save the start of the prompt so editing a wrapped line clears every row.
    const writePrompt = () => terminal.write(`\u001b7${prompt()}`);
    const redraw = () =>
      terminal.write(`\u001b8\u001b[J${prompt()}${terminalText(input)}`);
    const clearScreen = () => terminal.write("\u001b[2J\u001b[3J\u001b[H");
    const fit = () => {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        const bounds = container.current?.getBoundingClientRect();
        if (!disposed && bounds && bounds.width > 0 && bounds.height > 0) {
          fitAddon.fit();
        }
      });
    };

    terminal.writeln(
      `${colors.muted}Welcome to Ubuntu 24.04 LTS · SuTerm Demo${colors.reset}`,
    );
    terminal.writeln(
      `${colors.muted}交互演示 · 输入 help 查看可用命令${colors.reset}`,
    );
    terminal.writeln("");
    terminal.writeln(
      `${colors.green}${terminalText(host.user)}@${terminalText(host.name)}${colors.reset} ${colors.blue}~${colors.reset} $ cd ~/projects`,
    );
    terminal.writeln(`${prompt()}ls`);
    terminal.writeln(
      `${colors.blue}mesh-pipeline/    solver-tools/${colors.reset}    README.md`,
    );
    terminal.writeln("");
    if (isConnected) writePrompt();
    else terminal.writeln(`${colors.muted}[演示会话已断开]${colors.reset}`);
    liveProps.current.onPathChange?.(displayDirectory(state.directory, host));

    const setConnected = (connected: boolean, nextHost: DemoHost) => {
      if (connected === isConnected || disposed) return;
      terminal.clearSelection();
      isConnected = connected;
      terminal.options.disableStdin = !connected;
      input = "";
      historyDraft = "";
      historyIndex = history.length;
      terminal.write("\r\n");
      if (connected) {
        host = { ...nextHost };
        terminal.textarea?.setAttribute(
          "aria-label",
          `${terminalText(host.name)} 演示终端`,
        );
        state = initialDemoState(host);
        terminal.writeln(`${colors.muted}[已建立新的演示会话]${colors.reset}`);
        liveProps.current.onPathChange?.(
          displayDirectory(state.directory, host),
        );
        writePrompt();
      } else {
        terminal.writeln(
          `${colors.muted}[演示会话已断开 · 点击重新连接继续]${colors.reset}`,
        );
      }
    };

    const submit = () => {
      terminal.write("\r\n");
      if (input.trim()) {
        history.push(input);
        if (history.length > 100) history = history.slice(-100);
      }
      const result = runDemoCommand(input, state, host);
      state = result.state;
      input = "";
      historyDraft = "";
      historyIndex = history.length;
      if (result.clear) clearScreen();
      result.lines.forEach((line) => terminal.writeln(terminalText(line)));
      liveProps.current.onPathChange?.(displayDirectory(state.directory, host));
      writePrompt();
    };

    const subscription = terminal.onData((data) => {
      if (!isConnected) return;
      terminal.clearSelection();
      const tokens =
        data.slice(0, 16000).match(/\u001b\[[0-9;?]*[A-Za-z~]|[\s\S]/gu) ?? [];
      let previousWasReturn = false;
      for (const token of tokens) {
        if (token === "\r" || token === "\n") {
          if (!(token === "\n" && previousWasReturn)) submit();
          previousWasReturn = token === "\r";
        } else if (token === "\u007f" || token === "\b") {
          input = Array.from(input).slice(0, -1).join("");
          redraw();
          previousWasReturn = false;
        } else if (token === "\u0003") {
          terminal.write("^C\r\n");
          input = "";
          historyIndex = history.length;
          historyDraft = "";
          writePrompt();
          previousWasReturn = false;
        } else if (token === "\u000c") {
          clearScreen();
          writePrompt();
          terminal.write(terminalText(input));
          previousWasReturn = false;
        } else if (token === "\u001b[A" || token === "\u001b[B") {
          if (historyIndex === history.length) historyDraft = input;
          historyIndex =
            token === "\u001b[A"
              ? Math.max(0, historyIndex - 1)
              : Math.min(history.length, historyIndex + 1);
          input =
            historyIndex === history.length
              ? historyDraft
              : history[historyIndex];
          redraw();
          previousWasReturn = false;
        } else if (
          !token.startsWith("\u001b") &&
          terminalText(token) &&
          input.length < 4096
        ) {
          input += token;
          terminal.write(token);
          previousWasReturn = false;
        }
      }
    });
    const focus = () => liveProps.current.onFocus();
    container.current.addEventListener("focusin", focus);
    container.current.addEventListener("mousedown", beginSelection, true);
    container.current.ownerDocument.addEventListener("mouseup", endSelection);
    container.current.ownerDocument.addEventListener(
      "pointerdown",
      clearOutsideSelection,
      true,
    );
    const observer = new ResizeObserver(fit);
    observer.observe(container.current);
    const setInput = (text: string) => {
      if (!isConnected || disposed) return;
      terminal.clearSelection();
      input = terminalText(text).slice(0, 4096);
      historyIndex = history.length;
      historyDraft = input;
      redraw();
      terminal.focus();
    };
    runtime.current = { terminal, fit, setConnected, setInput };
    fit();
    const element = container.current;
    return () => {
      disposed = true;
      cancelAnimationFrame(fitFrame);
      cancelAnimationFrame(selectionFrame);
      observer.disconnect();
      element.removeEventListener("focusin", focus);
      element.removeEventListener("mousedown", beginSelection, true);
      element.ownerDocument.removeEventListener("mouseup", endSelection);
      element.ownerDocument.removeEventListener(
        "pointerdown",
        clearOutsideSelection,
        true,
      );
      subscription.dispose();
      runtime.current = null;
      terminal.dispose();
    };
  }, [props.sessionId]);

  useEffect(() => {
    runtime.current?.setConnected(props.connected, props.host);
  }, [props.sessionId, props.connected, props.host]);

  useEffect(() => {
    if (props.visible) runtime.current?.fit();
    else runtime.current?.terminal.clearSelection();
  }, [props.visible]);

  useEffect(() => {
    if (props.inputRequest) runtime.current?.setInput(props.inputRequest.text);
  }, [props.inputRequest?.id]);

  return (
    <div
      className="terminal-emulator"
      ref={container}
      role="group"
      aria-label={`${props.host.name} 演示终端`}
      data-session-id={props.sessionId}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: "hidden",
        height: "100%",
      }}
    />
  );
}
