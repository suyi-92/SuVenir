import { ImageAddon } from "@xterm/addon-image";
import type { IMarker, Terminal } from "@xterm/xterm";

export const terminalGraphicsLimits = {
  messageBytes: 16 * 1024 * 1024,
  imagePixels: 4096 * 4096,
  imageBytes: 64 * 1024 * 1024,
  totalBytes: 128 * 1024 * 1024,
  frames: 120,
  decodeMilliseconds: 5000,
};

type Controls = Record<string, string>;
export interface KittyPacket {
  controls: Controls;
  payload: Uint8Array;
}

/** SIXEL checkpoints retain the original per-image palette and transparent cells. */
export function encodeSixelPixels(
  width: number,
  height: number,
  pixels: Uint8ClampedArray,
): string {
  if (
    width < 1 ||
    height < 1 ||
    width * height > terminalGraphicsLimits.imagePixels ||
    pixels.length !== width * height * 4
  )
    throw new Error("SIXEL checkpoint pixel budget exceeded");
  const palette = new Map<number, number>();
  const started = performance.now();
  for (let index = 0; index < pixels.length; index += 4) {
    if (!pixels[index + 3]) continue;
    const rgb =
      (pixels[index] << 16) | (pixels[index + 1] << 8) | pixels[index + 2];
    if (!palette.has(rgb)) palette.set(rgb, palette.size);
    if (palette.size > 256)
      throw new Error("SIXEL checkpoint palette exceeds 256 colors");
  }
  let result = `\x1bP0;1q\"1;1;${width};${height}`;
  for (const [rgb, index] of palette)
    result += `#${index};2;${Math.round(((rgb >>> 16) / 255) * 100)};${Math.round((((rgb >>> 8) & 255) / 255) * 100)};${Math.round(((rgb & 255) / 255) * 100)}`;
  for (let band = 0; band < height; band += 6) {
    if (performance.now() - started > terminalGraphicsLimits.decodeMilliseconds)
      throw new Error("SIXEL checkpoint encoding timed out");
    const colors = new Map<number, Map<number, number>>();
    for (let y = band; y < Math.min(height, band + 6); y++)
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        if (!pixels[offset + 3]) continue;
        const color = palette.get(
          (pixels[offset] << 16) |
            (pixels[offset + 1] << 8) |
            pixels[offset + 2],
        )!;
        let masks = colors.get(color);
        if (!masks) {
          masks = new Map();
          colors.set(color, masks);
        }
        masks.set(x, (masks.get(x) ?? 0) | (1 << (y - band)));
      }
    let first = true;
    for (const [color, masks] of colors) {
      if (!first) result += "$";
      first = false;
      result += `#${color}`;
      const end = Math.max(...masks.keys());
      let previous = -1;
      let repeat = 0;
      const emit = () => {
        if (!repeat) return;
        const char = String.fromCharCode(previous + 63);
        result += repeat > 3 ? `!${repeat}${char}` : char.repeat(repeat);
      };
      for (let x = 0; x <= end; x++) {
        const mask = masks.get(x) ?? 0;
        if (mask === previous) repeat++;
        else {
          emit();
          previous = mask;
          repeat = 1;
        }
      }
      emit();
      if (result.length > terminalGraphicsLimits.messageBytes)
        throw new Error("SIXEL checkpoint exceeds16MiB");
    }
    if (band + 6 < height) result += "-";
  }
  return result + "\x1b\\";
}

export function parseKittyPacket(bytes: Uint8Array): KittyPacket {
  const separator = bytes.indexOf(59);
  const header = new TextDecoder("ascii").decode(
    separator < 0 ? bytes : bytes.subarray(0, separator),
  );
  if (header.length > 4096 || !/^[a-zA-Z0-9_=,\-]*$/.test(header))
    throw new Error("EINVAL:invalid graphics controls");
  const controls: Controls = {};
  for (const pair of header.split(",")) {
    if (!pair) continue;
    const match = /^([a-zA-Z])=([a-zA-Z0-9_\-]+)$/.exec(pair);
    if (!match || controls[match[1]] !== undefined)
      throw new Error("EINVAL:invalid graphics control");
    controls[match[1]] = match[2];
  }
  const encoded =
    separator < 0
      ? ""
      : new TextDecoder("ascii").decode(bytes.subarray(separator + 1));
  if (
    encoded.length > (terminalGraphicsLimits.messageBytes * 4) / 3 + 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
  )
    throw new Error("EINVAL:invalid image base64");
  const binary = atob(encoded);
  return {
    controls,
    payload: Uint8Array.from(binary, (char) => char.charCodeAt(0)),
  };
}

function integer(controls: Controls, key: string, fallback = 0): number {
  if (controls[key] === undefined) return fallback;
  const value = Number(controls[key]);
  if (!Number.isSafeInteger(value) || Math.abs(value) > 0x7fffffff)
    throw new Error(`EINVAL:invalid ${key}`);
  return value;
}

interface Frame {
  canvas: HTMLCanvasElement;
  gap: number;
}
interface KittyImage {
  id: number;
  number: number;
  frames: Frame[];
  bytes: number;
  frame: number;
  running: boolean;
  loading: boolean;
  waiting: boolean;
  elapsed: number;
  loops: number;
  played: number;
  timer?: ReturnType<typeof setTimeout>;
  touched: number;
}
interface Placement {
  id: number;
  imageId: number;
  marker: IMarker | undefined;
  alternate: boolean;
  row: number;
  column: number;
  controls: Controls;
  element: HTMLCanvasElement;
}
interface Chunk {
  controls: Controls;
  parts: Uint8Array[];
  size: number;
}
interface ImageBufferLine {
  _extendedAttrs: Record<number, { imageId: number; tileId: number } | undefined>;
  getBg(column: number): number;
}
interface GraphicsBuffer {
  lines: { get(row: number): ImageBufferLine | undefined };
  addMarker(row: number): IMarker;
}
interface SixelStoredImage {
  orig: HTMLCanvasElement | ImageBitmap | undefined;
  actual: HTMLCanvasElement | ImageBitmap | undefined;
  origCellSize: { width: number; height: number };
  actualCellSize: { width: number; height: number };
  marker: IMarker | undefined;
  tileCount: number;
  bufferType: "normal" | "alternate";
}
/** Fixed against addon-image 0.9.0 and xterm 6.0.0. Public tile access is active-buffer only. */
interface SixelStorageAccess {
  _images: Map<number, SixelStoredImage>;
  _renderer: { cellSize: { width: number; height: number } };
  _lastId: number;
  _needsFullClear: boolean;
  _fullyCleared: boolean;
  _evictOldest(pixels: number): number;
  _delImg(id: number): void;
  _writeToCell(line: ImageBufferLine, column: number, id: number, tile: number): void;
}

const renderers = new Set<TerminalGraphics>();
let clock = 0;
let bitmapDecodes = 0;
function reserveGraphics(extra: number, owner: TerminalGraphics): void {
  owner.rebalanceSixel(extra);
  const current = () =>
    Array.from(renderers).reduce(
      (sum, renderer) => sum + renderer.memoryUsage,
      0,
    );
  while (current() + extra > terminalGraphicsLimits.totalBytes) {
    const candidates = Array.from(renderers).flatMap((renderer) =>
      renderer.evictionCandidates(),
    );
    candidates.sort((left, right) => left.touched - right.touched);
    const oldest = candidates[0];
    if (!oldest) throw new Error("ENOSPC:terminal graphics cache is full");
    oldest.renderer.deleteImage(oldest.id);
  }
  owner.rebalanceSixel();
}

async function inflate(
  bytes: Uint8Array,
  maximum: number,
): Promise<Uint8Array> {
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const timeout = setTimeout(() => {
    void reader.cancel("image decompression timed out");
  }, terminalGraphicsLimits.decodeMilliseconds);
  const started = performance.now();
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.length;
      if (length > maximum)
        throw new Error("EFBIG:decompressed image exceeds budget");
      chunks.push(result.value);
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (performance.now() - started >= terminalGraphicsLimits.decodeMilliseconds)
    throw new Error("ETIMEDOUT:image decompression timed out");
  const data = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

async function boundedBitmap(payload: Uint8Array): Promise<ImageBitmap> {
  if (bitmapDecodes >= 4)
    throw new Error("EBUSY:image decoder concurrency budget exceeded");
  bitmapDecodes++;
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const decoding = createImageBitmap(
    new Blob([Uint8Array.from(payload)], { type: "image/png" }),
  )
    .then((bitmap) => {
      if (expired) {
        bitmap.close();
        throw new Error("ETIMEDOUT:image decode expired");
      }
      return bitmap;
    })
    .finally(() => {
      bitmapDecodes--;
    });
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error("ETIMEDOUT:image decoding timed out"));
    }, terminalGraphicsLimits.decodeMilliseconds);
  });
  try {
    return await Promise.race([decoding, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

export interface TerminalGraphicsOptions {
  sendRaw: (bytes: Uint8Array, origin: "protocol") => void | Promise<void>;
  onError?: (message: string) => void;
}
export interface TerminalGraphicsProjection {
  host: HTMLElement;
  terminal: Terminal;
  mapRow: (canonicalRow: number) => number | null;
  sourceRow: (projectedRow: number) => number | null;
}

/** Owned by the terminal itself so moving its DOM host retains image state. */
export class TerminalGraphics {
  private readonly sixel: ImageAddon;
  private readonly images = new Map<number, KittyImage>();
  private readonly placements = new Map<string, Placement>();
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly layer: HTMLDivElement;
  private chunks: Chunk | null = null;
  private nextId = 1;
  private disposed = false;
  private queue = Promise.resolve();
  private generation = 0;
  private inFlightBytes = 0;
  private playbackTime: number | null = null;
  private projection: TerminalGraphicsProjection | null = null;
  private projectionEvents: Array<{ dispose(): void }> = [];
  private projectionSixel: HTMLCanvasElement | null = null;
  private readonly terminal: Terminal;
  private readonly options: TerminalGraphicsOptions;

  constructor(terminal: Terminal, options: TerminalGraphicsOptions) {
    this.terminal = terminal;
    this.options = options;
    this.sixel = new ImageAddon({
      sixelSupport: true,
      iipSupport: false,
      pixelLimit: terminalGraphicsLimits.imagePixels,
      sixelSizeLimit: terminalGraphicsLimits.messageBytes,
      storageLimit: 16,
      showPlaceholder: true,
    });
    terminal.loadAddon(this.sixel);
    this.layer = document.createElement("div");
    this.layer.className = "terminal-kitty-graphics";
    Object.assign(this.layer.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      overflow: "hidden",
      zIndex: "1",
    });
    terminal.element?.append(this.layer);
    this.disposables.push(
      terminal.onRender(() => this.render()),
      terminal.onScroll(() => this.render()),
      terminal.onResize(() => this.render()),
      terminal.buffer.onBufferChange(() => this.render()),
    );
    renderers.add(this);
    this.rebalanceSixel();
  }

  get memoryUsage(): number {
    return this.ownedBytes + this.sixel.storageUsage * 1024 * 1024;
  }
  private get ownedBytes(): number {
    return (
      Array.from(this.images.values()).reduce(
        (sum, image) => sum + image.bytes,
        0,
      ) +
      Array.from(this.placements.values()).reduce(
        (sum, placement) =>
          sum + placement.element.width * placement.element.height * 4,
        0,
      ) +
      (this.projectionSixel
        ? this.projectionSixel.width * this.projectionSixel.height * 4
        : 0)
    );
  }
  evictionCandidates(): Array<{
    renderer: TerminalGraphics;
    id: number;
    touched: number;
  }> {
    return Array.from(this.images.values(), (image) => ({
      renderer: this,
      id: image.id,
      touched: image.touched,
    }));
  }
  rebalanceSixel(reserved = 0): void {
    const kitty = Array.from(renderers).reduce(
      (sum, renderer) => sum + renderer.ownedBytes,
      reserved,
    );
    const megabytes = Math.max(
      0,
      (terminalGraphicsLimits.totalBytes - kitty) /
        Math.max(1, renderers.size) /
        1024 /
        1024,
    );
    const limit = Math.floor(Math.min(32, megabytes) * 100) / 100;
    for (const renderer of renderers)
      if (
        Math.abs(renderer.sixel.storageLimit - limit) > 0.0001 ||
        renderer.sixel.storageUsage > limit
      )
        renderer.sixel.storageLimit = limit;
  }
  enforceBudget(): void {
    this.rebalanceSixel();
  }
  setPlaybackTime(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0)
      throw new Error("Invalid graphics playback time");
    const previous = this.playbackTime;
    this.playbackTime = seconds;
    for (const image of this.images.values()) {
      if (image.timer) {
        clearTimeout(image.timer);
        image.timer = undefined;
      }
      if (previous !== null && seconds >= previous)
        this.advanceAnimation(image, (seconds - previous) * 1000);
    }
    this.render();
  }
  setProjection(projection: TerminalGraphicsProjection | null): void {
    if (this.projection?.terminal === projection?.terminal) {
      this.projection = projection;
      this.render();
      return;
    }
    for (const event of this.projectionEvents.splice(0)) event.dispose();
    this.projection = projection;
    this.projectionSixel?.remove();
    this.projectionSixel = null;
    if (projection) {
      this.projectionSixel = document.createElement("canvas");
      Object.assign(this.projectionSixel.style, {
        position: "absolute",
        inset: "0",
        pointerEvents: "none",
      });
      this.layer.prepend(this.projectionSixel);
      this.projectionEvents.push(
        projection.terminal.onRender(() => this.render()),
        projection.terminal.onScroll(() => this.render()),
        projection.terminal.onResize(() => this.render()),
      );
    }
    this.render();
  }

  handle(payload: Uint8Array, replay = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (
      this.inFlightBytes + payload.length >
      terminalGraphicsLimits.messageBytes * 2
    ) {
      this.options.onError?.("Kitty 解码队列超过预算，已丢弃当前报文。");
      return Promise.resolve();
    }
    this.inFlightBytes += payload.length;
    const generation = this.generation;
    const result = this.queue.then(async () => {
      if (this.disposed || generation !== this.generation) return;
      let controls: Controls = {};
      try {
        const packet = parseKittyPacket(payload);
        controls = packet.controls;
        await this.process(packet, replay, generation);
      } catch (error) {
        if (this.disposed || generation !== this.generation) return;
        this.chunks = null;
        this.reply(
          controls,
          String(error instanceof Error ? error.message : error),
          replay,
          true,
        );
        this.options.onError?.(`Kitty 图形处理失败，${String(error)}`);
      }
    });
    this.queue = result
      .catch(() => undefined)
      .finally(() => {
        this.inFlightBytes -= payload.length;
      });
    return result;
  }

  reset(): void {
    this.generation++;
    this.nextId = 1;
    this.chunks = null;
    for (const id of Array.from(this.images.keys())) this.deleteImage(id);
    this.sixel.reset();
    if (this.playbackTime !== null) this.playbackTime = 0;
  }
  dispose(): void {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    for (const item of this.disposables) item.dispose();
    for (const event of this.projectionEvents.splice(0)) event.dispose();
    this.sixel.dispose();
    this.layer.remove();
    renderers.delete(this);
    this.rebalanceSixel();
  }

  deleteImage(id: number): void {
    const image = this.images.get(id);
    if (image?.timer) clearTimeout(image.timer);
    this.images.delete(id);
    for (const [key, placement] of this.placements)
      if (placement.imageId === id) this.deletePlacement(key);
  }

  checkpoint(): string {
    const pieces: string[] = ["\x1b7\x1b[?6l\x1b_Ga=d,d=A,q=2\x1b\\"];
    let size = pieces[0].length;
    const add = (text: string) => {
      size += text.length;
      if (size > terminalGraphicsLimits.messageBytes)
        throw new Error("图形录制检查点超过16MiB预算。");
      pieces.push(text);
    };
    const emit = (header: string, canvas: HTMLCanvasElement) => {
      const png = canvas.toDataURL("image/png").split(",", 2)[1];
      for (let offset = 0; offset < png.length; offset += 4096) {
        const more = offset + 4096 < png.length;
        add(
          `\x1b_G${offset === 0 ? header + "," : ""}m=${more ? 1 : 0};${png.slice(offset, offset + 4096)}\x1b\\`,
        );
      }
    };
    const buffer = this.terminal.buffer.active;
    const cell = this.terminal.element
      ?.querySelector(".xterm-screen")
      ?.getBoundingClientRect();
    const cellWidth =
      (cell?.width ?? this.terminal.cols * 8) / this.terminal.cols;
    const cellHeight =
      (cell?.height ?? this.terminal.rows * 16) / this.terminal.rows;
    // Reconstruct only visible SIXEL tiles. Future text and SIXEL then use the
    // addon's ordinary cell storage and erase/scroll behavior during playback.
    const groups = new Map<
      HTMLCanvasElement,
      { left: number; right: number; top: number; bottom: number }
    >();
    for (let row = 0; row < this.terminal.rows; row++)
      for (let column = 0; column < this.terminal.cols; column++) {
        const image = this.sixel.getImageAtBufferCell(
          column,
          buffer.baseY + row,
        );
        if (!image) continue;
        const bounds = groups.get(image);
        if (bounds) {
          bounds.left = Math.min(bounds.left, column);
          bounds.right = Math.max(bounds.right, column);
          bounds.top = Math.min(bounds.top, row);
          bounds.bottom = Math.max(bounds.bottom, row);
        } else
          groups.set(image, {
            left: column,
            right: column,
            top: row,
            bottom: row,
          });
      }
    if (groups.size) add("\x1b[?80h");
    for (const [original, bounds] of groups) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil((bounds.right - bounds.left + 1) * cellWidth);
      canvas.height = Math.ceil((bounds.bottom - bounds.top + 1) * cellHeight);
      if (canvas.width * canvas.height > terminalGraphicsLimits.imagePixels)
        throw new Error("SIXEL录制检查点超过像素预算。");
      const context = canvas.getContext("2d")!;
      for (let row = bounds.top; row <= bounds.bottom; row++)
        for (let column = bounds.left; column <= bounds.right; column++) {
          if (
            this.sixel.getImageAtBufferCell(column, buffer.baseY + row) !==
            original
          )
            continue;
          const tile = this.sixel.extractTileAtBufferCell(
            column,
            buffer.baseY + row,
          );
          if (tile)
            context.drawImage(
              tile,
              (column - bounds.left) * cellWidth,
              (row - bounds.top) * cellHeight,
              cellWidth,
              cellHeight,
            );
        }
      add(
        `\x1b[${bounds.top + 1};${bounds.left + 1}H` +
          encodeSixelPixels(
            canvas.width,
            canvas.height,
            context.getImageData(0, 0, canvas.width, canvas.height).data,
          ),
      );
    }
    if (groups.size) {
      const scrolling = (
        this.sixel as unknown as { _opts: { sixelScrolling: boolean } }
      )._opts.sixelScrolling;
      add(`\x1b[?80${scrolling ? "h" : "l"}`);
    }
    for (const image of this.images.values()) {
      emit(`a=t,f=100,i=${image.id},q=2,e=suterm_1,n=${image.number}`, image.frames[0].canvas);
      for (let index = 1; index < image.frames.length; index++)
        emit(
          `a=f,f=100,i=${image.id},z=${image.frames[index].gap || -1},q=2`,
          image.frames[index].canvas,
        );
      add(
          `\x1b_Ga=a,i=${image.id},r=1,z=${image.frames[0].gap || -1},q=2\x1b\\\x1b_Ga=a,i=${image.id},r=${image.frame + 1},s=${image.running ? (image.loading ? 2 : 3) : 1},v=${image.loops},e=suterm_1,j=${Math.floor(image.elapsed)},k=${image.played},l=${image.waiting ? 1 : 0},q=2\x1b\\`,
        );
    }
    for (const placement of this.placements.values()) {
      const targetBuffer = placement.alternate ? this.terminal.buffer.alternate : this.terminal.buffer.normal;
      const row = placement.marker
        ? placement.marker.line - targetBuffer.baseY
        : placement.row;
      if (row < 0 || row >= this.terminal.rows) continue;
      const controls: Controls = {
        ...placement.controls,
        a: "p",
        i: String(placement.imageId),
        p: String(placement.id),
        C: "1",
        q: "2",
        e: "suterm_1",
        j: placement.alternate ? "1" : "0",
        k: String(row),
        l: String(placement.column),
      };
      delete controls.m;
      delete controls.I;
      delete controls.t;
      delete controls.f;
      delete controls.s;
      delete controls.v;
      delete controls.o;
      add(
        `\x1b_G${Object.entries(
          controls,
        )
          .map(([key, value]) => `${key}=${value}`)
          .join(",")};\x1b\\`,
      );
    }
    add("\x1b8");
    if (buffer.type === "alternate") {
      for (const payload of this.checkpointNormalSixel()) {
        for (let offset = 0; offset < payload.length; offset += 3072) {
          const encoded = btoa(String.fromCharCode(...payload.subarray(offset, offset + 3072)));
          add(`\x1b_G${offset === 0 ? "a=q,e=suterm_sixel_1," : ""}m=${offset + 3072 < payload.length ? 1 : 0};${encoded}\x1b\\`);
        }
      }
    }
    add(`\x1b_Ga=q,e=suterm_1,n=${this.nextId},q=2\x1b\\`);
    // Completed m=1 APCs retain decoded data outside the byte pipeline. Restore
    // this unfinished transfer after all complete checkpoint image commands.
    if (this.chunks) {
      const header = Object.entries({ ...this.chunks.controls, m: "1" })
        .map(([key, value]) => `${key}=${value}`)
        .join(",");
      let first = true;
      for (const part of this.chunks.parts) {
        for (let offset = 0; offset < Math.max(1, part.length); offset += 3072) {
          const encoded = btoa(String.fromCharCode(...part.subarray(offset, offset + 3072)));
          add(`\x1b_G${first ? header : "m=1"};${encoded}\x1b\\`);
          first = false;
        }
      }
    }
    return pieces.join("");
  }

  private *checkpointNormalSixel(): Generator<Uint8Array> {
    const storage = (this.sixel as unknown as { _storage: SixelStorageAccess })._storage;
    const normal = this.terminal.buffer.normal;
    const buffer = (normal as unknown as { _buffer: GraphicsBuffer })._buffer;
    const groups = new Map<number, Array<[number, number, number]>>();
    for (let row = 0; row < this.terminal.rows; row++) {
      const line = buffer.lines.get(normal.baseY + row);
      if (!line) continue;
      for (let column = 0; column < this.terminal.cols; column++) {
        if (!(line.getBg(column) & 0x10000000)) continue;
        const cell = line._extendedAttrs[column];
        if (!cell || cell.imageId < 1 || cell.tileId < 0 || !storage._images.get(cell.imageId)?.orig) continue;
        const cells = groups.get(cell.imageId) ?? [];
        cells.push([row, column, cell.tileId]);
        groups.set(cell.imageId, cells);
      }
    }
    for (const [id, cells] of groups) {
      const image = storage._images.get(id)!;
      const canvas = document.createElement("canvas");
      canvas.width = image.orig!.width;
      canvas.height = image.orig!.height;
      canvas.getContext("2d")!.drawImage(image.orig!, 0, 0);
      yield new TextEncoder().encode(JSON.stringify({
        png: canvas.toDataURL("image/png").split(",", 2)[1],
        cellSize: image.origCellSize,
        cells,
      }));
    }
  }

  private async restoreNormalSixel(payload: Uint8Array, generation: number): Promise<void> {
    const snapshot = JSON.parse(new TextDecoder().decode(payload)) as {
      png?: unknown;
      cellSize?: { width?: unknown; height?: unknown };
      cells?: unknown;
    };
    const width = snapshot.cellSize?.width;
    const height = snapshot.cellSize?.height;
    if (
      typeof snapshot.png !== "string" ||
      typeof width !== "number" || !Number.isFinite(width) || width < 1 ||
      typeof height !== "number" || !Number.isFinite(height) || height < 1 ||
      !Array.isArray(snapshot.cells) || !snapshot.cells.length ||
      snapshot.cells.length > this.terminal.cols * this.terminal.rows
    ) throw new Error("EINVAL:invalid normal-screen SIXEL checkpoint");
    const cells: Array<[number, number, number]> = [];
    const positions = new Set<number>();
    for (const cell of snapshot.cells) {
      if (
        !Array.isArray(cell) || cell.length !== 3 || !cell.every(Number.isSafeInteger) ||
        cell[0] < 0 || cell[0] >= this.terminal.rows ||
        cell[1] < 0 || cell[1] >= this.terminal.cols || cell[2] < 0 ||
        positions.has(cell[0] * this.terminal.cols + cell[1])
      ) throw new Error("EINVAL:invalid normal-screen SIXEL cell map");
      positions.add(cell[0] * this.terminal.cols + cell[1]);
      cells.push(cell as [number, number, number]);
    }
    const packet = parseKittyPacket(new TextEncoder().encode("f=100;" + snapshot.png));
    const canvas = await this.decode(packet.payload, packet.controls);
    if (this.disposed || generation !== this.generation) return;
    const storage = (this.sixel as unknown as { _storage: SixelStorageAccess })._storage;
    const currentCellSize = storage._renderer.cellSize;
    const scaledWidth = Math.ceil(canvas.width * currentCellSize.width / width);
    const scaledHeight = Math.ceil(canvas.height * currentCellSize.height / height);
    const scaledPixels = scaledWidth * scaledHeight;
    if (
      !Number.isSafeInteger(scaledWidth) || !Number.isSafeInteger(scaledHeight) ||
      scaledWidth < 1 || scaledHeight < 1 ||
      scaledPixels > terminalGraphicsLimits.imagePixels ||
      scaledPixels * 4 > terminalGraphicsLimits.imageBytes
    ) throw new Error("EFBIG:rescaled normal-screen SIXEL exceeds the image budget");
    const tileCount = Math.ceil(canvas.width / width) * Math.ceil(canvas.height / height);
    if (!Number.isSafeInteger(tileCount) || cells.some(cell => cell[2] >= tileCount))
      throw new Error("EINVAL:normal-screen SIXEL tile is out of bounds");
    const rescaled = currentCellSize.width !== width || currentCellSize.height !== height;
    const storedPixels = canvas.width * canvas.height + (rescaled ? scaledPixels : 0);
    reserveGraphics(storedPixels * 4, this);
    const normal = this.terminal.buffer.normal;
    const buffer = (normal as unknown as { _buffer: GraphicsBuffer })._buffer;
    storage._evictOldest(storedPixels);
    let actual = canvas;
    if (rescaled) {
      actual = document.createElement("canvas");
      actual.width = scaledWidth;
      actual.height = scaledHeight;
      actual.getContext("2d")!.drawImage(canvas, 0, 0, scaledWidth, scaledHeight);
    }
    const id = ++storage._lastId;
    const marker = buffer.addMarker(normal.baseY + cells.reduce((last, cell) => Math.max(last, cell[0]), 0));
    marker.onDispose(() => storage._delImg(id));
    storage._images.set(id, {
      orig: canvas, actual,
      origCellSize: { width, height }, actualCellSize: currentCellSize,
      marker, tileCount: cells.length, bufferType: "normal",
    });
    for (const [row, column, tile] of cells) {
      const line = buffer.lines.get(normal.baseY + row);
      if (line) storage._writeToCell(line, column, id, tile);
    }
    storage._needsFullClear = true;
    storage._fullyCleared = false;
    this.enforceBudget();
    this.terminal.refresh(0, this.terminal.rows - 1);
  }

  private reply(
    controls: Controls,
    message: string,
    replay: boolean,
    error = false,
  ): void {
    const quiet = integer(controls, "q");
    if (replay || quiet === 2 || (quiet === 1 && !error) || this.disposed)
      return;
    const ids = ["i", "I", "p"]
      .filter((key) => controls[key] !== undefined)
      .map((key) => `${key}=${integer(controls, key)}`)
      .join(",");
    // A response needs a caller-supplied identity to avoid unsolicited text.
    if (!ids) return;
    Promise.resolve(
      this.options.sendRaw(
        new TextEncoder().encode(
          `\x1b_G${ids};${message.replace(/[\x00-\x1f\x7f]/g, " ")}\x1b\\`,
        ),
        "protocol",
      ),
    ).catch((error) => this.options.onError?.(String(error)));
  }

  private async process(
    packet: KittyPacket,
    replay: boolean,
    generation: number,
  ): Promise<void> {
    let { controls, payload } = packet;
    const action = controls.a ?? this.chunks?.controls.a ?? "t";
    if (this.chunks) {
      if (controls.i && controls.i !== this.chunks.controls.i)
        throw new Error("EINVAL:chunk image identity changed");
      this.chunks.parts.push(payload);
      this.chunks.size += payload.length;
      if (this.chunks.size > terminalGraphicsLimits.messageBytes)
        throw new Error("EFBIG:chunked image exceeds budget");
      if (controls.m === "1") return;
      const joined = new Uint8Array(this.chunks.size);
      let offset = 0;
      for (const part of this.chunks.parts) {
        joined.set(part, offset);
        offset += part.length;
      }
      controls = { ...this.chunks.controls, ...controls, a: action };
      payload = joined;
      this.chunks = null;
    } else if (controls.m === "1") {
      this.chunks = { controls, parts: [payload], size: payload.length };
      return;
    }
    const medium = controls.t ?? "d";
    if (medium !== "d")
      throw new Error(
        "ENOTSUP:file and shared-memory graphics require a local grant; use direct transmission",
      );
    if (replay && action === "q" && controls.e === "suterm_1") {
      const nextId = Number(controls.n);
      if (!Number.isSafeInteger(nextId) || nextId < 1)
        throw new Error("EINVAL:invalid checkpoint image counter");
      this.nextId = nextId;
      return;
    }
    if (replay && action === "q" && controls.e === "suterm_sixel_1") {
      await this.restoreNormalSixel(payload, generation);
      return;
    }
    if (action === "d") {
      this.remove(controls);
      return;
    }
    let id = integer(controls, "i");
    const number = integer(controls, "I");
    if (id && number) throw new Error("EINVAL:use image id or image number");
    if (!id && number)
      id =
        Array.from(this.images.values())
          .filter((image) => image.number === number)
          .at(-1)?.id ?? 0;
    if (action === "p") {
      if (!id || !this.images.has(id))
        throw new Error("ENOENT:image is not stored");
      this.place(id, controls, replay);
      this.reply(controls, "OK", replay);
      return;
    }
    if (action === "a") {
      this.animate(id, controls);
      if (replay && controls.e === "suterm_1") {
        const image = this.images.get(id)!;
        image.elapsed = Math.min(
          image.frames[image.frame].gap,
          Math.max(0, integer(controls, "j")),
        );
        image.played = Math.max(0, integer(controls, "k"));
        image.waiting = image.loading && integer(controls, "l") === 1;
      }
      this.reply(controls, "OK", replay);
      return;
    }
    if (action === "c") {
      this.compose(id, controls);
      this.reply(controls, "OK", replay);
      return;
    }
    if (action === "q" && controls.e) {
      if (!["f", "a", "c"].includes(controls.e))
        throw new Error("ENOTSUP:unsupported graphics feature query");
      this.reply(controls, "OK", replay);
      return;
    }
    if (!["t", "T", "q", "f"].includes(action))
      throw new Error("ENOTSUP:unknown graphics action");
    const frame = await this.decode(payload, controls);
    if (this.disposed || generation !== this.generation) return;
    if (action === "q") {
      this.reply(controls, "OK", replay);
      return;
    }
    id ||= this.nextId++;
    this.nextId = Math.max(this.nextId, id + 1);
    const bytes = frame.width * frame.height * 4;
    if (action === "f") {
      const image = this.images.get(id);
      if (!image) throw new Error("ENOENT:animation image is not stored");
      if (
        image.frames.length >= terminalGraphicsLimits.frames ||
        image.bytes + bytes > terminalGraphicsLimits.imageBytes
      )
        throw new Error("ENOSPC:animation frame budget exceeded");
      const target = integer(controls, "r");
      const base = integer(controls, "c");
      const existing = target > 0 ? image.frames[target - 1] : undefined;
      const canvas = document.createElement("canvas");
      canvas.width = image.frames[0].canvas.width;
      canvas.height = image.frames[0].canvas.height;
      if (
        canvas.width * canvas.height * 4 + image.bytes >
        terminalGraphicsLimits.imageBytes
      )
        throw new Error("ENOSPC:animation canvas budget exceeded");
      const context = canvas.getContext("2d")!;
      const baseFrame = base > 0 ? image.frames[base - 1] : existing;
      if (base > 0 && !baseFrame)
        throw new Error("ENOENT:animation base frame is missing");
      if (baseFrame) context.drawImage(baseFrame.canvas, 0, 0);
      if (integer(controls, "X") === 1)
        context.clearRect(
          integer(controls, "x"),
          integer(controls, "y"),
          frame.width,
          frame.height,
        );
      context.drawImage(frame, integer(controls, "x"), integer(controls, "y"));
      const added = canvas.width * canvas.height * 4;
      reserveGraphics(existing ? 0 : added, this);
      if (!this.images.has(id)) throw new Error("ENOSPC:animation was evicted");
      const next = {
        canvas,
        gap:
          controls.z && integer(controls, "z") !== 0
            ? Math.max(0, integer(controls, "z"))
            : (existing?.gap ?? 40),
      };
      if (target > 0) {
        if (!existing)
          throw new Error("ENOENT:animation target frame is missing");
        image.frames[target - 1] = next;
      } else {
        image.frames.push(next);
        image.bytes += added;
        if (image.loading && image.waiting) {
          image.frame = image.frames.length - 1;
          image.elapsed = 0;
          image.waiting = false;
          this.scheduleAnimation(image);
        }
      }
      image.touched = ++clock;
      this.render();
      this.reply(controls, "OK", replay);
      return;
    }
    this.deleteImage(id);
    reserveGraphics(bytes, this);
    this.images.set(id, {
      id,
      number: replay && controls.e === "suterm_1" ? integer(controls, "n") : number,
      frames: [{ canvas: frame, gap: 0 }],
      bytes,
      frame: 0,
      running: false,
      loading: false,
      waiting: false,
      elapsed: 0,
      loops: 1,
      played: 0,
      touched: ++clock,
    });
    this.rebalanceSixel();
    if (action === "T") this.place(id, controls, replay);
    this.reply({ ...controls, i: String(id) }, "OK", replay);
  }

  private async decode(
    payload: Uint8Array,
    controls: Controls,
  ): Promise<HTMLCanvasElement> {
    const format = integer(controls, "f", 32);
    if (![24, 32, 100].includes(format))
      throw new Error("ENOTSUP:unsupported image pixel format");
    const started = performance.now();
    if (controls.o && controls.o !== "z")
      throw new Error("ENOTSUP:unsupported image compression");
    if (controls.o === "z")
      payload = await inflate(payload, terminalGraphicsLimits.imageBytes);
    let width = integer(controls, "s");
    let height = integer(controls, "v");
    if (format === 100) {
      const signature = [137, 80, 78, 71, 13, 10, 26, 10];
      if (
        payload.length < 24 ||
        signature.some((byte, index) => payload[index] !== byte)
      )
        throw new Error("EINVAL:PNG header is missing");
      const view = new DataView(
        payload.buffer,
        payload.byteOffset,
        payload.byteLength,
      );
      width = view.getUint32(16);
      height = view.getUint32(20);
    }
    if (
      width <= 0 ||
      height <= 0 ||
      width * height > terminalGraphicsLimits.imagePixels
    )
      throw new Error("EFBIG:image pixel budget exceeded");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("ENOTSUP:canvas is unavailable");
    if (format === 100) {
      const bitmap = await boundedBitmap(payload);
      try {
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    } else {
      const channels = format / 8;
      if (payload.length !== width * height * channels)
        throw new Error("EINVAL:pixel payload length mismatch");
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let pixel = 0; pixel < width * height; pixel++) {
        rgba[pixel * 4] = payload[pixel * channels];
        rgba[pixel * 4 + 1] = payload[pixel * channels + 1];
        rgba[pixel * 4 + 2] = payload[pixel * channels + 2];
        rgba[pixel * 4 + 3] =
          channels === 4 ? payload[pixel * channels + 3] : 255;
      }
      context.putImageData(new ImageData(rgba, width, height), 0, 0);
    }
    if (performance.now() - started > terminalGraphicsLimits.decodeMilliseconds)
      throw new Error("ETIMEDOUT:image decoding exceeded budget");
    return canvas;
  }

  private place(id: number, controls: Controls, replay: boolean): void {
    if (["P", "Q", "H", "V"].some((key) => controls[key] !== undefined))
      throw new Error("ENOTSUP:relative image placements are unavailable");
    if (integer(controls, "U"))
      throw new Error("ENOTSUP:Unicode placeholder placements are unavailable");
    const image = this.images.get(id)!;
    if (this.placements.size >= 256)
      throw new Error("ENOSPC:placement count exceeds budget");
    const placementId = integer(controls, "p");
    const key = `${id}:${placementId}`;
    const restored = replay && controls.e === "suterm_1";
    const bufferFlag = restored ? integer(controls, "j") : 0;
    if (restored && bufferFlag !== 0 && bufferFlag !== 1)
      throw new Error("EINVAL:invalid checkpoint placement buffer");
    const buffer = restored
      ? bufferFlag === 1 ? this.terminal.buffer.alternate : this.terminal.buffer.normal
      : this.terminal.buffer.active;
    const row = restored ? integer(controls, "k") : buffer.cursorY;
    const column = restored ? integer(controls, "l") : buffer.cursorX;
    if (row < 0 || row >= this.terminal.rows || column < 0 || column >= this.terminal.cols)
      throw new Error("EINVAL:invalid checkpoint placement position");
    this.deletePlacement(key);
    reserveGraphics(
      image.frames[0].canvas.width * image.frames[0].canvas.height * 4,
      this,
    );
    if (!this.images.has(id))
      throw new Error("ENOSPC:placement image was evicted");
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, {
      position: "absolute",
      pointerEvents: "none",
    });
    this.layer.append(canvas);
    const normal = (this.terminal.buffer.normal as unknown as { _buffer: GraphicsBuffer })._buffer;
    this.placements.set(key, {
      id: placementId,
      imageId: id,
      marker:
        buffer.type === "normal" ? normal.addMarker(buffer.baseY + row) : undefined,
      alternate: buffer.type === "alternate",
      row,
      column,
      controls,
      element: canvas,
    });
    image.touched = ++clock;
    this.render();
    if (!integer(controls, "C")) {
      const cell = this.cellSize();
      const rows = integer(
        controls,
        "r",
        Math.ceil(image.frames[0].canvas.height / cell.height),
      );
      const columns = integer(
        controls,
        "c",
        Math.ceil(image.frames[0].canvas.width / cell.width),
      );
      // CSI C clamps at the right edge and line feeds use xterm's normal scroll.
      this.terminal.write(
        `${"\n".repeat(Math.min(65535, Math.max(0, rows - 1)))}\x1b[${Math.max(1, columns)}C`,
      );
    }
  }

  private cellSize(): { width: number; height: number } {
    const terminal = this.projection?.terminal ?? this.terminal;
    const screen = terminal.element
      ?.querySelector(".xterm-screen")
      ?.getBoundingClientRect();
    return {
      width: (screen?.width || terminal.cols * 8) / terminal.cols,
      height: (screen?.height || terminal.rows * 16) / terminal.rows,
    };
  }
  private render(): void {
    if (this.disposed) return;
    const host = this.projection?.host ?? this.terminal.element;
    if (this.layer.parentElement !== host) host?.append(this.layer);
    const cell = this.cellSize();
    const buffer = this.terminal.buffer.active;
    this.renderProjectedSixel(cell);
    for (const [key, placement] of this.placements) {
      const image = this.images.get(placement.imageId);
      if (!image || placement.marker?.isDisposed) {
        this.deletePlacement(key);
        continue;
      }
      const frame = image.frames[image.frame]?.canvas ?? image.frames[0].canvas;
      const controls = placement.controls;
      const sourceX = integer(controls, "x");
      const sourceY = integer(controls, "y");
      const sourceWidth = integer(controls, "w", frame.width - sourceX);
      const sourceHeight = integer(controls, "h", frame.height - sourceY);
      if (
        sourceX < 0 ||
        sourceY < 0 ||
        sourceWidth <= 0 ||
        sourceHeight <= 0 ||
        sourceX + sourceWidth > frame.width ||
        sourceY + sourceHeight > frame.height
      ) {
        this.deletePlacement(key);
        continue;
      }
      const columns = integer(controls, "c");
      const rows = integer(controls, "r");
      const width =
        columns > 0
          ? columns * cell.width
          : rows > 0
            ? (rows * cell.height * sourceWidth) / sourceHeight
            : sourceWidth;
      const height =
        rows > 0
          ? rows * cell.height
          : columns > 0
            ? (columns * cell.width * sourceHeight) / sourceWidth
            : sourceHeight;
      const absolute = placement.marker?.line ?? buffer.baseY + placement.row;
      const mapped = this.projection
        ? this.projection.mapRow(absolute)
        : absolute;
      const viewport =
        this.projection?.terminal.buffer.active.viewportY ?? buffer.viewportY;
      const row = mapped === null ? -1 : mapped - viewport;
      Object.assign(placement.element.style, {
        left: `${placement.column * cell.width + integer(controls, "X")}px`,
        top: `${row * cell.height + integer(controls, "Y")}px`,
        width: `${Math.max(0, width)}px`,
        height: `${Math.max(0, height)}px`,
        zIndex: String(integer(controls, "z")),
        display:
          mapped !== null &&
          placement.alternate === (buffer.type === "alternate")
            ? "block"
            : "none",
      });
      placement.element.width = sourceWidth;
      placement.element.height = sourceHeight;
      placement.element
        .getContext("2d")
        ?.drawImage(
          frame,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          placement.element.width,
          placement.element.height,
        );
    }
    this.rebalanceSixel();
  }
  private renderProjectedSixel(cell: { width: number; height: number }): void {
    const projection = this.projection;
    const canvas = this.projectionSixel;
    if (!projection || !canvas) return;
    const width = Math.ceil(projection.terminal.cols * cell.width);
    const height = Math.ceil(projection.terminal.rows * cell.height);
    if (width * height > terminalGraphicsLimits.imagePixels) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    if (canvas.width !== width || canvas.height !== height) {
      const extra =
        Math.max(0, width * height - canvas.width * canvas.height) * 4;
      try {
        reserveGraphics(extra, this);
      } catch {
        canvas.width = 0;
        canvas.height = 0;
        return;
      }
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, width, height);
    const viewport = projection.terminal.buffer.active.viewportY;
    for (let row = 0; row < projection.terminal.rows; row++) {
      const source = projection.sourceRow(viewport + row);
      if (source === null) continue;
      for (let column = 0; column < projection.terminal.cols; column++) {
        const tile = this.sixel.extractTileAtBufferCell(column, source);
        if (tile)
          context.drawImage(
            tile,
            column * cell.width,
            row * cell.height,
            cell.width,
            cell.height,
          );
      }
    }
  }
  private deletePlacement(key: string): void {
    const placement = this.placements.get(key);
    placement?.element.remove();
    placement?.marker?.dispose();
    this.placements.delete(key);
  }
  private remove(controls: Controls): void {
    const selector = controls.d ?? "a";
    const mode = selector.toLowerCase();
    const id = integer(controls, "i");
    const number = integer(controls, "I");
    const placementId = integer(controls, "p");
    if (mode === "f") {
      const image = this.images.get(id);
      const frame = integer(controls, "r");
      if (
        image &&
        frame > 0 &&
        image.frames[frame - 1] &&
        image.frames.length > 1
      ) {
        image.bytes -=
          image.frames[frame - 1].canvas.width *
          image.frames[frame - 1].canvas.height *
          4;
        image.frames.splice(frame - 1, 1);
        image.frame = Math.min(image.frame, image.frames.length - 1);
      }
      this.render();
      return;
    }
    if (!["a", "i", "n", "p", "q", "x", "y", "z", "c"].includes(mode))
      throw new Error("EINVAL:unsupported delete selector");
    const selected = new Set<number>();
    const buffer = this.terminal.buffer.active;
    for (const [key, placement] of this.placements) {
      const image = this.images.get(placement.imageId)!;
      const row = placement.marker
        ? placement.marker.line - buffer.viewportY
        : placement.row;
      const match =
        mode === "a" ||
        (mode === "i" &&
          placement.imageId === id &&
          (!placementId || placement.id === placementId)) ||
        (mode === "n" && image.number === number) ||
        (mode === "p" &&
          placement.column === integer(controls, "x") - 1 &&
          row === integer(controls, "y") - 1) ||
        (mode === "q" &&
          placement.column === integer(controls, "x") - 1 &&
          row === integer(controls, "y") - 1 &&
          integer(placement.controls, "z") === integer(controls, "z")) ||
        (mode === "x" && placement.column === integer(controls, "x") - 1) ||
        (mode === "y" && row === integer(controls, "y") - 1) ||
        (mode === "z" &&
          integer(placement.controls, "z") === integer(controls, "z")) ||
        (mode === "c" &&
          placement.column === buffer.cursorX &&
          row === buffer.cursorY);
      if (match) {
        selected.add(placement.imageId);
        this.deletePlacement(key);
      }
    }
    if (selector !== mode) {
      if (mode === "a")
        for (const imageId of Array.from(this.images.keys()))
          this.deleteImage(imageId);
      else if (mode === "i") this.deleteImage(id);
      else if (mode === "n")
        for (const image of Array.from(this.images.values())) {
          if (image.number === number) this.deleteImage(image.id);
        }
      else for (const imageId of selected) this.deleteImage(imageId);
    }
  }
  private animate(id: number, controls: Controls): void {
    const image = this.images.get(id);
    if (!image) throw new Error("ENOENT:animation image is missing");
    if (image.timer) clearTimeout(image.timer);
    const frame = integer(controls, "r");
    if (frame) {
      if (!image.frames[frame - 1])
        throw new Error("ENOENT:animation frame is missing");
      image.frame = frame - 1;
      image.elapsed = 0;
    }
    if (controls.z && integer(controls, "z") !== 0)
      image.frames[image.frame].gap = Math.max(0, integer(controls, "z"));
    const loops = integer(controls, "v");
    if (loops > 0) image.loops = loops;
    const state = integer(
      controls,
      "s",
      image.running ? (image.loading ? 2 : 3) : 1,
    );
    if (state < 1 || state > 3)
      throw new Error("EINVAL:invalid animation state");
    const wasRunning = image.running;
    image.running = state !== 1;
    image.loading = state === 2;
    image.waiting = false;
    if (state === 1 || !wasRunning) image.played = 0;
    this.advanceAnimation(image, 0);
    this.render();
    this.scheduleAnimation(image);
  }
  private advanceAnimation(image: KittyImage, delta: number): void {
    if (!image.running || image.waiting || !image.frames.length) return;
    const duration = image.frames.reduce((sum, frame) => sum + frame.gap, 0);
    if (duration === 0) {
      image.frame = image.frames.length - 1;
      image.waiting = true;
      return;
    }
    let phase =
      image.frames
        .slice(0, image.frame)
        .reduce((sum, frame) => sum + frame.gap, 0) +
      image.elapsed +
      delta;
    if (image.loading && phase >= duration) {
      image.frame = image.frames.length - 1;
      image.elapsed = image.frames.at(-1)!.gap;
      image.waiting = true;
      return;
    }
    const cycles = Math.floor(phase / duration);
    image.played += cycles;
    if (image.loops > 1 && image.played >= image.loops - 1) {
      image.running = false;
      image.frame = image.frames.length - 1;
      image.elapsed = 0;
      return;
    }
    phase %= duration;
    let index = 0;
    while (
      index < image.frames.length - 1 &&
      phase >= image.frames[index].gap
    ) {
      phase -= image.frames[index].gap;
      index++;
    }
    image.frame = index;
    image.elapsed = phase;
  }
  private scheduleAnimation(image: KittyImage): void {
    if (image.timer) {
      clearTimeout(image.timer);
      image.timer = undefined;
    }
    if (
      this.disposed ||
      this.playbackTime !== null ||
      !image.running ||
      image.waiting
    )
      return;
    const started = performance.now();
    image.timer = setTimeout(
      () => {
        image.timer = undefined;
        if (this.disposed || !this.images.has(image.id)) return;
        this.advanceAnimation(image, performance.now() - started);
        this.render();
        this.scheduleAnimation(image);
      },
      Math.max(1, image.frames[image.frame].gap - image.elapsed),
    );
  }
  private compose(id: number, controls: Controls): void {
    const image = this.images.get(id);
    const source = image?.frames[integer(controls, "r", 1) - 1];
    const destination = image?.frames[integer(controls, "c", 1) - 1];
    if (!source || !destination)
      throw new Error("ENOENT:composition frame is missing");
    const context = destination.canvas.getContext("2d")!;
    const width = integer(controls, "w", source.canvas.width);
    const height = integer(controls, "h", source.canvas.height);
    if (integer(controls, "C"))
      context.clearRect(
        integer(controls, "X"),
        integer(controls, "Y"),
        width,
        height,
      );
    context.drawImage(
      source.canvas,
      integer(controls, "x"),
      integer(controls, "y"),
      width,
      height,
      integer(controls, "X"),
      integer(controls, "Y"),
      width,
      height,
    );
    this.render();
  }
}

export function installTerminalGraphics(
  terminal: Terminal,
  options: TerminalGraphicsOptions,
): TerminalGraphics {
  return new TerminalGraphics(terminal, options);
}
