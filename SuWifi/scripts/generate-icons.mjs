import {writeFileSync} from 'node:fs';
import {crc32, deflateSync} from 'node:zlib';

const sizes = [16, 20, 24, 32, 48, 64, 256];
const samples = 8;

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

function render(size) {
  const tiny = size <= 20;
  const radii = tiny ? [0.25, 0.48] : size === 24 ? [0.18, 0.34, 0.50] : [0.17, 0.325, 0.48];
  const halfStroke = tiny ? 0.059 : size === 24 ? 0.043 : 0.037;
  const dot = tiny ? 0.084 : 0.063;
  const corner = 0.23;
  const edge = size <= 24 ? 0.5 : 0.47;
  const stride = 1 + size * 4;
  const pixels = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let coverage = 0, ink = 0;
      for (let v = 0; v < samples; v++) {
        for (let u = 0; u < samples; u++) {
          const dx = Math.abs((x + (u + 0.5) / samples) / size - 0.5);
          const py = (y + (v + 0.5) / samples) / size;
          if (Math.hypot(Math.max(0, dx - edge + corner),
            Math.max(0, Math.abs(py - 0.5) - edge + corner)) > corner) continue;
          coverage++;
          const dy = 0.735 - py;
          const radius = Math.hypot(dx, dy);
          // Outside the arc sector, measure to the rounded stroke cap.
          if (radius <= dot || radii.some(r => (dx <= dy ? Math.abs(radius - r) :
            Math.hypot(dx - r * Math.SQRT1_2, dy - r * Math.SQRT1_2)) <= halfStroke)) ink++;
        }
      }
      if (!coverage) continue;
      const t = (0.25 * x + 0.75 * y) / (size - 1);
      const mix = (base, end, white) => Math.round((base + (end - base) * t) * (1 - ink / coverage) + white * ink / coverage);
      pixels.set([mix(201, 181, 250), mix(100, 82, 249), mix(66, 50, 245),
        Math.round(255 * coverage / samples ** 2)], y * stride + 1 + x * 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}

const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
const frames = sizes.map((size, index) => {
  const png = render(size);
  const entry = 6 + 16 * index;
  directory.set([size % 256, size % 256, 0, 0, 1, 0, 32, 0], entry);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
  return png;
});
const icons = new URL('../src-tauri/icons/', import.meta.url);
writeFileSync(new URL('icon.png', icons), frames.at(-1));
writeFileSync(new URL('icon.ico', icons), Buffer.concat([directory, ...frames]));
