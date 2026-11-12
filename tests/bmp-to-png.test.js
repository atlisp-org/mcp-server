// BMP → PNG 转码守卫：
//   export_bmp 的截图要能真正回到 AI 侧，必须从 CAD 机器读回并按 PNG 传输
//   （未压缩 BMP 的 base64 会超过 worker 单条响应上限，且客户端普遍不支持 image/bmp）。
//   这里直接验证转码结果（PNG 结构 + 解压后的像素行），并做源码级守卫确保
//   dist 构建会把 bmp-to-png.js 一起拷进包（否则 worker 在发布版里 import 失败）。
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { bmpToPng } from '../src/bmp-to-png.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readSource(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

/** @param {{width:number,height:number,bitCount?:number,topDown?:boolean,compression?:number,pixels:number[][][]}} o */
function makeBmp({ width, height, bitCount = 24, topDown = false, compression = 0, pixels }) {
  const bytesPerPixel = bitCount / 8;
  const stride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  const pixelSize = stride * height;
  const buf = Buffer.alloc(54 + pixelSize);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(topDown ? -height : height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(bitCount, 28);
  buf.writeUInt32LE(compression, 30);
  buf.writeUInt32LE(pixelSize, 34);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixels[y][x];
      const p = 54 + y * stride + x * bytesPerPixel;
      buf[p] = b;
      buf[p + 1] = g;
      buf[p + 2] = r;
      if (bitCount === 32) buf[p + 3] = 255;
    }
  }
  return buf;
}

function pngChunks(png) {
  const chunks = {};
  let offset = 8;
  while (offset < png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    chunks[type] = png.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
  }
  return chunks;
}

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const GRAY = [128, 128, 128];

describe('bmpToPng', () => {
  it('converts bottom-up 24-bit BMP and flips rows for PNG (top-down)', () => {
    // BMP 行序：第 0 行是图像最下面一行
    const bmp = makeBmp({
      width: 3,
      height: 2,
      pixels: [[RED, GREEN, BLUE], [WHITE, BLACK, GRAY]],
    });

    const out = bmpToPng(bmp);
    expect(out).not.toBeNull();
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(out.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const chunks = pngChunks(out.png);
    expect(chunks.IHDR.readUInt32BE(0)).toBe(3);
    expect(chunks.IHDR.readUInt32BE(4)).toBe(2);
    expect(chunks.IHDR[8]).toBe(8);
    expect(chunks.IHDR[9]).toBe(2);
    expect(chunks.IEND).toBeDefined();

    const raw = zlib.inflateSync(chunks.IDAT);
    // 每行：1 字节 filter(0) + 3 像素 × 3 通道
    expect(raw.length).toBe((3 * 3 + 1) * 2);
    expect([...raw.subarray(0, 10)]).toEqual([
      0,
      ...WHITE, ...BLACK, ...GRAY,
    ]);
    expect([...raw.subarray(10)]).toEqual([
      0,
      ...RED, ...GREEN, ...BLUE,
    ]);
  });

  it('keeps row order for top-down BMP (negative height)', () => {
    const bmp = makeBmp({
      width: 2,
      height: 2,
      topDown: true,
      pixels: [[RED, GREEN], [BLUE, WHITE]],
    });

    const raw = zlib.inflateSync(pngChunks(bmpToPng(bmp).png).IDAT);
    expect([...raw]).toEqual([0, ...RED, ...GREEN, 0, ...BLUE, ...WHITE]);
  });

  it('converts 32-bit BGRA BMP (drops alpha)', () => {
    const bmp = makeBmp({
      width: 2,
      height: 1,
      bitCount: 32,
      pixels: [[RED, BLUE]],
    });

    const raw = zlib.inflateSync(pngChunks(bmpToPng(bmp).png).IDAT);
    expect([...raw]).toEqual([0, ...RED, ...BLUE]);
  });

  it('rejects unsupported BMP variants instead of producing garbage', () => {
    const rle = makeBmp({ width: 2, height: 1, pixels: [[RED, BLUE]] });
    rle.writeUInt32LE(1, 30); // BI_RLE8
    expect(bmpToPng(rle)).toBeNull();

    const core = makeBmp({ width: 2, height: 1, pixels: [[RED, BLUE]] });
    core.writeUInt32LE(12, 14); // BITMAPCOREHEADER
    expect(bmpToPng(core)).toBeNull();

    const sixteenBit = makeBmp({ width: 2, height: 1, pixels: [[RED, BLUE]] });
    sixteenBit.writeUInt16LE(16, 28);
    expect(bmpToPng(sixteenBit)).toBeNull();

    expect(bmpToPng(Buffer.from('not a bmp'))).toBeNull();
    expect(bmpToPng(Buffer.alloc(54))).toBeNull();
    expect(bmpToPng(null)).toBeNull();
  });
});

describe('导出图片链路的源码守卫', () => {
  it('worker 实现 readImageBase64，并复用 bmpToPng', () => {
    const src = readSource('src/cad-worker.js');
    expect(src).toContain('readImageBase64');
    expect(src).toContain("from './bmp-to-png.js'");
    expect(src).toContain('bmpToPng(raw)');
    expect(src).toContain('msg.deleteAfterRead');
  });

  it('cad.js 暴露 readImageBase64（直接与连接池均可用）', () => {
    const src = readSource('src/cad.js');
    expect(src).toContain('async readImageBase64(filePath, options');
    expect(src).toContain("type: 'readImageBase64'");
  });

  it('构建时把 bmp-to-png.js 复制进 dist（worker 是原样拷贝，不经过 bundle）', () => {
    const src = readSource('scripts/copy-assets.mjs');
    expect(src).toContain("'bmp-to-png.js'");
  });
});
