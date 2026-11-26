import { useEffect, useRef, useState } from "react";
import { Button, Notice, SelectField, TextField, useTheme } from "@sukit/primitives";
import { RecordingDisplay } from "./terminal-recording-display";
import { resolveTerminalTheme } from "./terminal-theme";
import { RecordingPlayback, type PlaybackSnapshot, type RecordingFrame } from "./terminal-recording-model";
import "@xterm/xterm/css/xterm.css";
import "./terminal-recording.css";

export interface TerminalRecordingPlayerProps {
  recordingId: number;
  cols: number;
  rows: number;
  frameCount: number;
  title: string;
  onRequestPage(after: number): Promise<RecordingFrame[]>;
}
const blank: PlaybackSnapshot = { position: 0, duration: 0, speed: 1, playing: false, seeking: false, frame: 0, error: "" };

/** Display-only playback. No SSH input, file selection, trigger or clipboard hooks. */
export function TerminalRecordingPlayer({ recordingId, cols, rows, frameCount, title, onRequestPage }: TerminalRecordingPlayerProps) {
  const container = useRef<HTMLDivElement>(null);
  const player = useRef<RecordingPlayback | null>(null);
  const currentDisplay = useRef<RecordingDisplay | null>(null);
  const request = useRef(onRequestPage); request.current = onRequestPage;
  const [snapshot, setSnapshot] = useState(blank);
  const [seek, setSeek] = useState("0");
  const [graphicsMessage, setGraphicsMessage] = useState("");
  const { resolved, preset } = useTheme();
  const theme = useRef({ resolved, preset });
  theme.current = { resolved, preset };
  useEffect(() => {
    if (!container.current) return;
    const display = new RecordingDisplay(container.current, { cols, rows, theme: resolveTerminalTheme(theme.current.resolved, theme.current.preset), onError: setGraphicsMessage });
    currentDisplay.current = display;
    const playback = new RecordingPlayback({ cols, rows, frames: frameCount }, after => request.current(after), {
      reset: async (nextCols, nextRows) => {
        await display.reset(nextCols, nextRows);
        setGraphicsMessage("");
      },
      write: text => display.write(text),
      resize: (nextCols, nextRows) => display.resize(nextCols, nextRows),
      time: seconds => display.time(seconds),
    });
    player.current = playback; setSnapshot(playback.getSnapshot());
    const remove = playback.subscribe(() => setSnapshot(playback.getSnapshot()));
    void playback.initialize();
    return () => { remove(); playback.dispose(); display.dispose(); player.current = null; currentDisplay.current = null; };
  }, [recordingId, cols, rows, frameCount]);
  useEffect(() => { currentDisplay.current?.setTheme(resolveTerminalTheme(resolved, preset)); }, [resolved, preset]);
  return <section className="terminal-recording-player" aria-label={`${title} 录制播放器`}>
    <div className="recording-toolbar"><Button disabled={snapshot.seeking || !!snapshot.error} onClick={() => snapshot.playing ? player.current?.pause() : void player.current?.play()}>{snapshot.playing ? "暂停播放" : "播放"}</Button>
      <SelectField label="播放速度" value={String(snapshot.speed)} onValueChange={value => player.current?.setSpeed(Number(value))} options={[0.25, 0.5, 1, 1.5, 2, 4, 8].map(value => ({ value: String(value), label: `${value}×` }))} />
      <TextField label="跳转秒数" type="number" min={0} max={snapshot.duration} step={0.1} value={seek} onChange={event => setSeek(event.target.value)} />
      <Button variant="secondary" disabled={snapshot.seeking || !seek || !Number.isFinite(Number(seek)) || Number(seek) < 0 || Number(seek) > snapshot.duration} onClick={() => void player.current?.seek(Number(seek))}>跳转</Button>
      <Button variant="ghost" onClick={() => void player.current?.seek(0)}>回到开始</Button>
    </div>
    <p role="status">{snapshot.seeking ? "正在按顺序重建画面" : `${snapshot.position.toFixed(1)} / ${snapshot.duration.toFixed(1)} 秒`} · {snapshot.frame} / {frameCount} 帧</p>
    {snapshot.error && <Notice tone="danger">{snapshot.error}</Notice>}
    {graphicsMessage && <Notice tone="warning">{graphicsMessage}</Notice>}
    <div className="recording-screen sk-scroll" tabIndex={0} role="region" aria-label={`${title} 回放画面`}><div ref={container} className="recording-terminal" /></div>
  </section>;
}
