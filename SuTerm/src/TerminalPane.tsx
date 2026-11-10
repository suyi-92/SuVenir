import { useEffect, useRef } from "react";
import { Terminal, type IMarker } from "@xterm/xterm";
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
      reflowCursorLine: true,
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
    let promptMarker: IMarker | undefined;
    let transcript = "";
    const inputQueue: Array<
      | { tokens: Iterator<RegExpMatchArray>; previousWasReturn: boolean }
      | { replacement: string }
    > = [];
    let drainingInput = false;
    let inputTimer: number | undefined;
    let inputGeneration = 0;
    const cancelPendingInput = () => {
      inputGeneration++;
      inputQueue.length = 0;
      window.clearTimeout(inputTimer);
      inputTimer = undefined;
      drainingInput = false;
    };
    const outputQueue: Array<(done: () => void) => void> = [];
    let writing = false;
    const writeNext = () => {
      if (disposed) return;
      const operation = outputQueue.shift();
      if (!operation) return;
      writing = true;
      operation(() => {
        writing = false;
        writeNext();
      });
    };
    // Continue synchronously from write callbacks so xterm can parse the next
    // operation in the same batch while buffer reads and resizes stay ordered.
    const enqueue = (operation: (done: () => void) => void) => {
      outputQueue.push(operation);
      if (!writing) writeNext();
    };
    const write = (text: string) => enqueue((done) => terminal.write(text, done));
    const remember = (text: string) => {
      // Retain enough complete logical lines to rebuild the 3000-row scrollback.
      transcript = `${transcript}${text}`.split("\r\n").slice(-3001).join("\r\n");
    };
    const writeLine = (text: string) => {
      remember(`${text}\r\n`);
      write(`${text}\r\n`);
    };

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
    const writePrompt = () => {
      const text = prompt();
      enqueue((done) => {
        promptMarker?.dispose();
        promptMarker = terminal.registerMarker();
        terminal.write(text, done);
      });
    };
    const redraw = () => {
      const text = `${prompt()}${terminalText(input)}`;
      const output = transcript;
      enqueue((done) => {
        const row = promptMarker && !promptMarker.isDisposed
          ? promptMarker.line - terminal.buffer.active.baseY
          : -1;
        if (row >= 0) {
          terminal.write(`\u001b[${row + 1};1H\u001b[J${text}`, done);
          return;
        }
        // Cursor addressing cannot reach scrollback. Rebuild only when editing
        // has scrolled the prompt out of the viewport, preserving committed output.
        terminal.write(`\u001b[2J\u001b[3J\u001b[H${output}`, () => {
          if (disposed) return done();
          promptMarker?.dispose();
          promptMarker = terminal.registerMarker();
          terminal.write(text, done);
        });
      });
    };
    const finishPrompt = (suffix: string) => {
      remember(`${prompt()}${terminalText(input)}${suffix}`);
      write(suffix);
    };
    const clearScreen = () => {
      transcript = "";
      write("\u001b[2J\u001b[3J\u001b[H");
    };
    const fit = () => {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        enqueue((done) => {
          const bounds = container.current?.getBoundingClientRect();
          if (bounds && bounds.width > 0 && bounds.height > 0) {
            const { cols, rows } = terminal;
            fitAddon.fit();
            if (isConnected && (terminal.cols !== cols || terminal.rows !== rows)) {
              // Reflow preserves text but can leave the cursor at the old column.
              // Queue a redraw after pending output so subsequent input appends
              // to the actual prompt, including prompts wrapped across rows.
              redraw();
            }
          }
          done();
        });
      });
    };

    writeLine(
      `${colors.muted}Welcome to Ubuntu 24.04 LTS · SuTerm Demo${colors.reset}`,
    );
    writeLine(
      `${colors.muted}交互演示 · 输入 help 查看可用命令${colors.reset}`,
    );
    writeLine("");
    writeLine(
      `${colors.green}${terminalText(host.user)}@${terminalText(host.name)}${colors.reset} ${colors.blue}~${colors.reset} $ cd ~/projects`,
    );
    writeLine(`${prompt()}ls`);
    writeLine(
      `${colors.blue}mesh-pipeline/    solver-tools/${colors.reset}    README.md`,
    );
    writeLine("");
    if (isConnected) writePrompt();
    else writeLine(`${colors.muted}[演示会话已断开]${colors.reset}`);
    liveProps.current.onPathChange?.(displayDirectory(state.directory, host));

    const setConnected = (connected: boolean, nextHost: DemoHost) => {
      if (connected === isConnected || disposed) return;
      cancelPendingInput();
      terminal.clearSelection();
      if (isConnected) finishPrompt("\r\n");
      else writeLine("");
      isConnected = connected;
      terminal.options.disableStdin = !connected;
      input = "";
      historyDraft = "";
      historyIndex = history.length;
      if (connected) {
        host = { ...nextHost };
        terminal.textarea?.setAttribute(
          "aria-label",
          `${terminalText(host.name)} 演示终端`,
        );
        state = initialDemoState(host);
        writeLine(`${colors.muted}[已建立新的演示会话]${colors.reset}`);
        liveProps.current.onPathChange?.(
          displayDirectory(state.directory, host),
        );
        writePrompt();
      } else {
        writeLine(
          `${colors.muted}[演示会话已断开 · 点击重新连接继续]${colors.reset}`,
        );
      }
    };

    const submit = () => {
      finishPrompt("\r\n");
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
      result.lines.forEach((line) => writeLine(terminalText(line)));
      liveProps.current.onPathChange?.(displayDirectory(state.directory, host));
      writePrompt();
    };

    const drainInput = () => {
      if (disposed || !isConnected) return;
      drainingInput = true;
      const generation = inputGeneration;
      let appended = "";
      let edited = false;
      const flushInput = () => {
        if (edited) redraw();
        else if (appended) write(appended);
        appended = "";
        edited = false;
      };
      // Bound both parsing and command work. Keep the full data in its iterator,
      // then wait for xterm to consume this batch before processing more input.
      let processed = 0;
      let submitted = 0;
      while (inputQueue.length && processed < 2048 && submitted < 32) {
        const operation = inputQueue[0];
        if ("replacement" in operation) {
          flushInput();
          input = operation.replacement;
          historyIndex = history.length;
          historyDraft = input;
          redraw();
          inputQueue.shift();
          processed++;
          continue;
        }
        const next = operation.tokens.next();
        if (next.done) {
          inputQueue.shift();
          continue;
        }
        const token = next.value[0];
        processed++;
        if (token === "\r" || token === "\n") {
          flushInput();
          if (!(token === "\n" && operation.previousWasReturn)) {
            submit();
            submitted++;
          }
          operation.previousWasReturn = token === "\r";
        } else if (token === "\u007f" || token === "\b") {
          input = Array.from(input).slice(0, -1).join("");
          edited = true;
          operation.previousWasReturn = false;
        } else if (token === "\u0003") {
          flushInput();
          finishPrompt("^C\r\n");
          input = "";
          historyIndex = history.length;
          historyDraft = "";
          writePrompt();
          operation.previousWasReturn = false;
        } else if (token === "\u000c") {
          flushInput();
          clearScreen();
          writePrompt();
          write(terminalText(input));
          operation.previousWasReturn = false;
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
          edited = true;
          operation.previousWasReturn = false;
        } else if (
          !token.startsWith("\u001b") &&
          terminalText(token) &&
          input.length + token.length <= 4096
        ) {
          input += token;
          appended += token;
          operation.previousWasReturn = false;
        }
      }
      flushInput();
      enqueue((done) => {
        done();
        if (disposed || generation !== inputGeneration) return;
        if (inputQueue.length) {
          inputTimer = window.setTimeout(drainInput, 0);
        } else {
          drainingInput = false;
        }
      });
    };
    const subscription = terminal.onData((data) => {
      if (!isConnected || disposed) return;
      terminal.clearSelection();
      inputQueue.push({
        tokens: data.matchAll(/\u001b\[[0-9;?]*[A-Za-z~]|[\s\S]/gu),
        previousWasReturn: false,
      });
      if (!drainingInput) drainInput();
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
      inputQueue.push({ replacement: terminalText(text).slice(0, 4096) });
      if (!drainingInput) drainInput();
      terminal.focus();
    };
    runtime.current = { terminal, fit, setConnected, setInput };
    fit();
    const element = container.current;
    return () => {
      disposed = true;
      cancelPendingInput();
      outputQueue.length = 0;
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
      promptMarker?.dispose();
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
