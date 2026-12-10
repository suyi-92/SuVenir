import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Checkbox, TextField, ThemeProvider, useTheme } from "@sukit/primitives";
import { SftpDirectoryTable } from "../../../src/SftpDirectoryTable";
import type { SftpEntry } from "../../../src/sftp-files";
import "@sukit/primitives/styles.css";
import "../../../src/sftp-files.css";

const originalDateFormat = Date.prototype.toLocaleString;
let dateFormats = 0;
Date.prototype.toLocaleString = function(...args) { dateFormats++; return Reflect.apply(originalDateFormat, this, args); };

const initial: SftpEntry[] = [
  { name: "report.dat", kind: "file", size: 123, modified: 1_700_000_000, permissions: 0o100644 },
  { name: "folder", kind: "directory", size: null, modified: 1_700_000_000, permissions: 0o40755 },
  { name: "link\n中文", kind: "symlink", size: 12, modified: null, permissions: 0o120777 },
  { name: "未知类型", kind: "device", size: null, modified: null, permissions: null },
  { name: `长文件名-${"长名称".repeat(90)}.dat`, kind: "file", size: 2048, modified: 0, permissions: 0o100600 },
];
const listing = (count: number): SftpEntry[] => Array.from({ length: count }, (_, index) => ({
  name: `file-${String(index).padStart(5, "0")}-${"x".repeat(220)}.dat`,
  kind: "file", size: index, modified: 1_700_000_000 + index, permissions: 0o100644,
}));
const control: any = { events: [], measurements: [], dateFormats: () => dateFormats };
(window as any).__sftpDirectoryTable = control;

function Fixture() {
  const { setMode } = useTheme();
  const [entries, setEntries] = useState(initial);
  const [selectedNames, setSelectedNames] = useState<string[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [progress, setProgress] = useState(0);
  const [callbackGeneration, setCallbackGeneration] = useState(1);
  const [path, setPath] = useState("/original");
  const [identity, setIdentity] = useState("job:/original:request");
  const [reference, setReference] = useState(false);
  useLayoutEffect(() => {
    control.entries = entries;
    control.callbackGeneration = callbackGeneration;
    if (control.pendingMeasurement) {
      const pending = control.pendingMeasurement;
      control.pendingMeasurement = null;
      const measurement = { label: pending.label, renderCommitMs: performance.now() - pending.started,
        layoutMs: 0, firstFrameMs: 0, secondFrameMs: 0, rows: entries.length, disabled, painted: false };
      const layoutStart = performance.now();
      void document.querySelector(".sftp-directory")!.scrollHeight;
      measurement.layoutMs = performance.now() - layoutStart;
      control.measurements.push(measurement);
      requestAnimationFrame(() => {
        measurement.firstFrameMs = performance.now() - pending.started;
        requestAnimationFrame(() => {
          measurement.secondFrameMs = performance.now() - pending.started;
          measurement.painted = true;
        });
      });
    }
    control.load = (count: number) => setEntries(listing(count));
    control.append = (count: number) => setEntries(current => listing(current.length + count));
    control.patch = (name: string, patch: Partial<SftpEntry>) => setEntries(current => current.map(entry => entry.name === name ? { ...entry, ...patch } : entry));
    control.progress = () => setProgress(value => value + 1);
    control.callbacks = (generation: number) => setCallbackGeneration(generation);
    control.selected = (names: string[]) => setSelectedNames(names);
    control.disabled = (value: boolean) => setDisabled(value);
    control.identity = (value: string) => setIdentity(value);
    control.reference = (value: boolean) => setReference(value);
    control.theme = (value: "light" | "dark") => setMode(value);
    control.beginListing = (label: string) => {
      control.pendingMeasurement = { label, started: performance.now() };
      setDisabled(true);
    };
    control.completeListing = (label: string, added: number) => {
      control.pendingMeasurement = { label, started: performance.now() };
      setEntries(current => listing(current.length + added));
      setDisabled(false);
    };
  });
  return <main className="sftp-files" style={{ width: "calc(100% - 32px)", maxWidth: 1200, margin: 16 }}>
    <div data-testid="directory-path-draft"><TextField label="路径草稿" value={path} onChange={event => setPath(event.target.value)} /></div>
    <p role="status" aria-label="传输进度">进度 {progress}</p>
    <Button onClick={() => setProgress(value => value + 1)}>更新进度</Button>
    <div className="sftp-directory sk-scroll" role="region" aria-label="远端目录" tabIndex={0} aria-busy={false}>
      <SftpDirectoryTable key={identity} entries={entries.map(entry => ({ ...entry }))} selectedNames={[...selectedNames]} disabled={disabled}
        onToggleEntry={(name, checked) => {
          control.events.push({ type: "toggle", name, checked, generation: callbackGeneration });
          setSelectedNames(current => checked ? [...new Set([...current, name])] : current.filter(value => value !== name));
        }}
        onEnterEntry={name => control.events.push({ type: "enter", name, generation: callbackGeneration })} />
    </div>
    <Button>目录后操作</Button>
    {reference && <section data-testid="direct-disabled-controls">
      <Checkbox label="直接禁用复选框" hideLabel checked disabled onCheckedChange={() => {}} />
      <Button size="sm" variant="ghost" treatment="text" fullWidth disabled><span className="sftp-entry-label">folder/</span></Button>
    </section>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<ThemeProvider><Fixture /></ThemeProvider>);
