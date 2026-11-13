import assert from "node:assert/strict";
import test from "node:test";
import { appendMonitorHistory, calculateMonitorSample, MonitorFrameParser, monitorFrameBudget,
  type MainFrame, type MonitorFrame } from "../src/linux-monitor.ts";
import { buildLinuxMonitorCommand, buildLinuxMonitorScript } from "../src/linux-monitor-collector.ts";

function wire(sequence = 1, seconds = 10, rows = "", kind = "main"): string {
  return `BEGIN\t1\tattempt\t${kind}\t${sequence}\t${seconds}\tboot\n${rows}END\tattempt\t${kind}\t${sequence}\n`;
}
function main(sequence = 1, seconds = 10, rows = ""): string {
  return wire(sequence, seconds, `${rows}META\t100\t1\t0\t0\nPROC\t42\t1\t100\t200\t1024\tname%09with%0Aline%25\n`);
}
function parse(value: string): MonitorFrame[] {
  const frames: MonitorFrame[] = [];
  new MonitorFrameParser("attempt", frame => frames.push(frame), message => assert.fail(message))
    .feed(new TextEncoder().encode(value));
  return frames;
}
function raw(): MainFrame {
  return parse(main(1, 10, "CPU\t100\t0\t100\t700\t50\t10\t20\t20\nMEM\t2048\t1024\nNET\teth0\t1\t9007199254740993\t100\n"))[0] as MainFrame;
}

test("sample framing accepts split UTF-8, coalesced frames and escaped process names", () => {
  const frames: MonitorFrame[] = [];
  const parser = new MonitorFrameParser("attempt", frame => frames.push(frame), assert.fail);
  const data = new TextEncoder().encode(`login banner\n${main().replace("name%09", "中文)%09")}${wire(1, 10, "STATUS\tok\nFS\toverlay\t2048\t1024\t1024\t50\t/a path%25\n", "disk")}`);
  for (const byte of data) parser.feed(new Uint8Array([byte]));
  assert.equal(frames.length, 2);
  assert.equal((frames[0] as MainFrame).processes[0].name, "中文)\twith\nline%");
  assert.equal(frames[1].kind, "disk");
  if (frames[1].kind === "disk") assert.equal(frames[1].filesystems[0].mount, "/a path%");
});

test("differences preserve integers above 2^53 and use actual remote monotonic elapsed time", () => {
  const previous = raw();
  const current: MainFrame = { ...previous, sequence: 2n, seconds: 15,
    cpu: [150n, 0n, 100n, 740n, 50n, 10n, 20n, 30n],
    interfaces: [{ ...previous.interfaces[0], rx: previous.interfaces[0].rx + 25n, tx: 150n }],
    processes: [{ ...previous.processes[0], ticks: 1300n }] };
  const sample = calculateMonitorSample(current, previous, 1000);
  assert.equal(sample.cpu, 60);
  assert.equal(sample.interfaces[0].rx, 5);
  assert.equal(sample.interfaces[0].tx, 10);
  assert.equal(sample.processes[0].cpu, 200);
  assert.equal(sample.processes[0].rss, 1024 * 1024);
  assert.equal(calculateMonitorSample(previous, null, 0).cpu, null);
});

test("reboot, equal time, process PID reuse, interface recreation and counter rollback reset their baselines", () => {
  const previous = raw();
  for (const current of [{ ...previous, boot: "new-boot", seconds: 15 }, previous]) {
    const sample = calculateMonitorSample(current, previous, 0);
    assert.equal(sample.cpu, null);
    assert.equal(sample.interfaces[0].rx, null);
    assert.equal(sample.processes[0].cpu, null);
  }
  const current = { ...previous, seconds: 15, cpu: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
    interfaces: [{ ...previous.interfaces[0], index: "2" }],
    processes: [{ ...previous.processes[0], start: 2n }] };
  const sample = calculateMonitorSample(current, previous, 0);
  assert.equal(sample.cpu, null);
  assert.equal(sample.interfaces[0].rx, null);
  assert.equal(sample.processes[0].cpu, null);
  const rollback = calculateMonitorSample({ ...previous, seconds: 15,
    interfaces: [{ ...previous.interfaces[0], rx: 0n }] }, previous, 0);
  assert.equal(rollback.interfaces[0].rx, null);
});

test("missing MemAvailable and CLK_TCK keep other fields available", () => {
  const frame = parse(main().replace("META\t100", "MEM\t2048\t\nMETA\t0"))[0] as MainFrame;
  const sample = calculateMonitorSample({ ...frame, seconds: 15 }, frame, 0);
  assert.equal(sample.memory?.total, 2048 * 1024);
  assert.equal(sample.memory?.available, null);
  assert.equal(sample.processes[0].cpu, null);
  assert.equal(sample.processes[0].rss, 1024 * 1024);
});

test("invalid, incomplete, duplicate and out-of-order frames leave accepted state intact", () => {
  const frames: MonitorFrame[] = [];
  const errors: string[] = [];
  const parser = new MonitorFrameParser("attempt", frame => frames.push(frame), message => errors.push(message));
  parser.feed(new TextEncoder().encode(main() + main() + main(2, 15).replace("END\tattempt", "END\twrong") + main(3, 20) + main(2, 25)));
  parser.feed(new TextEncoder().encode("BEGIN\t1\tattempt\tmain\t4\t20\tboot\n"));
  parser.finish();
  assert.deepEqual(frames.map(frame => frame.sequence), [1n, 3n]);
  assert.equal(errors.length, 4);
});

test("new sequence with a non-increasing clock cannot replace the accepted counter baseline", () => {
  let previous: MainFrame | null = null;
  const samples = [] as ReturnType<typeof calculateMonitorSample>[];
  const parser = new MonitorFrameParser("attempt", frame => {
    if (frame.kind !== "main") return;
    samples.push(calculateMonitorSample(frame, previous, 0));
    previous = frame;
  }, () => {});
  parser.feed(new TextEncoder().encode(main(1, 10) + main(2, 9) + main(3, 10) + main(4, 15).replace("\t100\t200", "\t600\t200")));
  assert.equal(samples.length, 2);
  assert.equal(samples[1].processes[0].cpu, 100);
});

test("oversized frames recover at the next complete header", () => {
  const frames: MonitorFrame[] = [];
  const errors: string[] = [];
  const parser = new MonitorFrameParser("attempt", frame => frames.push(frame), message => errors.push(message));
  parser.feed(new TextEncoder().encode(`BEGIN\t1\tattempt\tmain\t1\t10\tboot\n${"x".repeat(monitorFrameBudget + 1)}\n`));
  parser.feed(new TextEncoder().encode(main(2)));
  assert.equal(frames.length, 1);
  assert.ok(errors.length > 0);
});

test("valid data larger than the transport credit window parses packet by packet", () => {
  const frames: MonitorFrame[] = [];
  const rows = Array.from({ length: 3000 }, (_, index) => `NET\tinterface-${index}-${"a".repeat(80)}\t${index}\t1\t2\n`).join("");
  const data = new TextEncoder().encode(main(1, 10, rows));
  assert.ok(data.length > 256 * 1024);
  const parser = new MonitorFrameParser("attempt", frame => frames.push(frame), assert.fail);
  for (let index = 0; index < data.length; index += 16_384) parser.feed(data.slice(index, index + 16_384));
  assert.equal((frames[0] as MainFrame).interfaces.length, 3000);
});

test("malformed counters, encoded text and process scope cannot enter accepted frames", () => {
  const examples = [main().replace("\t100\t200", "\t-1\t200"), main().replace("name%09", "name%XX"),
    main().replace("META\t100\t1", "META\t100\t2"), main().replace("\t100\t200", "\t18446744073709551616\t200")];
  for (const value of examples) {
    let accepted = false;
    new MonitorFrameParser("attempt", () => { accepted = true; }, () => {}).feed(new TextEncoder().encode(value));
    assert.equal(accepted, false);
  }
});

test("history retains at most sixty numeric points over five minutes", () => {
  const sample = calculateMonitorSample(raw(), null, 0);
  let history = [] as ReturnType<typeof appendMonitorHistory>;
  for (let index = 0; index < 100; index++) history = appendMonitorHistory(history, { ...sample, receivedAt: index * 5000 });
  assert.equal(history.length, 60);
  history = appendMonitorHistory(history, { ...sample, receivedAt: 1_000_000 });
  assert.equal(history.length, 1);
});

test("collector exports the same foreground script for the normal exec entry", () => {
  const script = buildLinuxMonitorScript("attempt");
  assert.ok(script.includes("interval=5"));
  assert.ok(script.includes("trap cleanup EXIT"));
  assert.ok(script.includes("HUP INT TERM PIPE"));
  assert.equal(buildLinuxMonitorCommand("attempt"), `sh -c '${script.replaceAll("'", "'\\''")}'`);
  assert.throws(() => buildLinuxMonitorScript("bad'command"));
});
