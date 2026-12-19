// Writes office-building-with-target icons as PNGs using only Node built-ins.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUTPUT_DIR = new URL('../icons/', import.meta.url);
const BG_TOP = [13, 116, 207];
const BG_BOTTOM = [7, 73, 138];
const BUILDING = [250, 252, 255];
const WINDOW = [8, 79, 150];
const TARGET_RED = [240, 48, 42];
const TARGET_WHITE = [255, 255, 255];
const TARGET_HALO = [7, 73, 138];
const SUPERSAMPLES = 8;

const TARGET_CX = 0.715;
const TARGET_CY = 0.725;

mkdirSync(OUTPUT_DIR, { recursive: true });
for (const size of SIZES) {
  writeFileSync(new URL(`icon${size}.png`, OUTPUT_DIR), encodePng(size, renderIcon(size)));
}
console.log(`Wrote ${SIZES.map((size) => `icon${size}.png`).join(', ')} to icons/`);

function renderIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [red, green, blue, alpha] = shadePixel(x, y, size);
      pixels.set([red, green, blue, alpha], (y * size + x) * 4);
    }
  }
  return pixels;
}

function shadePixel(x, y, size) {
  let covered = 0;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;

  for (let sy = 0; sy < SUPERSAMPLES; sy++) {
    for (let sx = 0; sx < SUPERSAMPLES; sx++) {
      const u = (x + (sx + 0.5) / SUPERSAMPLES) / size;
      const v = (y + (sy + 0.5) / SUPERSAMPLES) / size;
      if (!insideRoundedSquare(u, v)) continue;
      covered++;
      const [r, g, b] = sampleColour(u, v);
      rSum += r;
      gSum += g;
      bSum += b;
    }
  }

  if (covered === 0) return [0, 0, 0, 0];
  return [
    Math.round(rSum / covered),
    Math.round(gSum / covered),
    Math.round(bSum / covered),
    Math.round((covered / SUPERSAMPLES ** 2) * 255),
  ];
}

function sampleColour(u, v) {
  const target = sampleTarget(u, v);
  if (target) return target;
  if (insideBuildingCutout(u, v)) return WINDOW;
  if (insideBuilding(u, v)) return BUILDING;
  return gradientBackground(v);
}

function gradientBackground(v) {
  const t = Math.min(1, Math.max(0, v));
  return BG_TOP.map((channel, i) => channel + (BG_BOTTOM[i] - channel) * t);
}

function insideRoundedSquare(u, v, radius = 0.22) {
  const dx = Math.max(radius - u, 0, u - (1 - radius));
  const dy = Math.max(radius - v, 0, v - (1 - radius));
  return dx * dx + dy * dy <= radius * radius;
}

function inRect(u, v, left, right, top, bottom) {
  return u >= left && u <= right && v >= top && v <= bottom;
}

function insideBuilding(u, v) {
  const leftCornice = inRect(u, v, 0.18, 0.52, 0.16, 0.20);
  const leftTower = inRect(u, v, 0.21, 0.49, 0.20, 0.81);
  const rightCornice = inRect(u, v, 0.51, 0.79, 0.35, 0.39);
  const rightWing = inRect(u, v, 0.51, 0.76, 0.39, 0.81);
  const baseline = inRect(u, v, 0.18, 0.77, 0.80, 0.835);
  return leftCornice || leftTower || rightCornice || rightWing || baseline;
}

function insideBuildingCutout(u, v) {
  // Left tower: 2 columns x 3 rows of bold office windows
  const leftCols = [
    [0.255, 0.33],
    [0.37, 0.445],
  ];
  const leftRows = [
    [0.245, 0.335],
    [0.38, 0.47],
    [0.515, 0.605],
  ];
  for (const [l, r] of leftCols) {
    for (const [t, b] of leftRows) {
      if (inRect(u, v, l, r, t, b)) return true;
    }
  }

  // Left tower double lobby entrance
  const leftDoor = inRect(u, v, 0.285, 0.342, 0.68, 0.80);
  const rightDoor = inRect(u, v, 0.358, 0.415, 0.68, 0.80);
  if (leftDoor || rightDoor) return true;

  // Right wing: 2 columns x 2 rows of bold office windows
  const rightCols = [
    [0.545, 0.62],
    [0.655, 0.73],
  ];
  const rightRows = [
    [0.435, 0.525],
    [0.57, 0.66],
  ];
  for (const [l, r] of rightCols) {
    for (const [t, b] of rightRows) {
      if (inRect(u, v, l, r, t, b)) return true;
    }
  }

  return false;
}

function sampleTarget(u, v) {
  const dist = Math.hypot(u - TARGET_CX, v - TARGET_CY);
  if (dist > 0.215) return null;
  if (dist > 0.195) return TARGET_HALO;
  if (dist > 0.132) return TARGET_RED;
  if (dist > 0.072) return TARGET_WHITE;
  return TARGET_RED;
}

function encodePng(size, rgba) {
  const rowLength = size * 4;
  const scanlines = Buffer.alloc((rowLength + 1) * size);
  for (let y = 0; y < size; y++) {
    rgba.copy(scanlines, y * (rowLength + 1) + 1, y * rowLength, (y + 1) * rowLength);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, checksum]);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
