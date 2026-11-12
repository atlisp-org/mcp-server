/**
 * bmp-to-png.js — 纯 Node（zlib 内建）实现的 BMP → PNG 转码。
 *
 * 为什么需要它：
 *   1. CAD 的 `SAVEIMG` 只能产出未压缩 BMP（1080p 视口约 6MB），转 base64
 *      后约 8MB，刚好撞上 `cad.js` 的 MAX_BUFFER_SIZE（单条 worker 响应 8MB）；
 *   2. 多数 MCP 客户端只接受 image/png|jpeg|gif|webp，`image/bmp` 无法显示。
 *   转成 PNG 后典型视口图降到几百 KB，既能通过 worker 通道，也能被客户端渲染。
 *
 * 只处理 SAVEIMG 实际产出的「未压缩 24/32 位 BMP」；其余格式（RLE、16 位、
 * 调色板、BITMAPCOREHEADER）返回 null，由调用方回退为原始文件。
 */

import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/**
 * 把未压缩 24/32 位 BMP 转为 PNG。
 *
 * @param {Buffer} bmp BMP 文件内容
 * @returns {{ png: Buffer, width: number, height: number } | null}
 *   无法识别的 BMP 返回 null（调用方应回退为原始文件）。
 */
export function bmpToPng(bmp) {
  if (!Buffer.isBuffer(bmp) || bmp.length < 54) return null;
  if (bmp.toString('ascii', 0, 2) !== 'BM') return null;

  const pixelOffset = bmp.readUInt32LE(10);
  const dibSize = bmp.readUInt32LE(14);
  if (dibSize < 40) return null; // BITMAPCOREHEADER / OS2 头不支持

  const width = bmp.readInt32LE(18);
  const rawHeight = bmp.readInt32LE(22);
  const bitCount = bmp.readUInt16LE(28);
  const compression = bmp.readUInt32LE(30);

  if (compression !== 0) return null;            // BI_RLE8/BI_RLE4/BI_BITFIELDS 不支持
  if (bitCount !== 24 && bitCount !== 32) return null;
  if (width <= 0 || rawHeight === 0) return null;

  // 负高度表示自顶向下存储；正高度是 BMP 默认的自下而上
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  const bytesPerPixel = bitCount / 8;
  const stride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  if (pixelOffset + stride * height > bmp.length) return null;

  // PNG 每行前置一个 filter 字节（0 = None），像素 BGR(A) → RGB
  const rowBytes = width * 3;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const src = pixelOffset + srcRow * stride;
    let dst = y * (rowBytes + 1);
    raw[dst++] = 0;
    for (let x = 0; x < width; x++) {
      const p = src + x * bytesPerPixel;
      raw[dst++] = bmp[p + 2];
      raw[dst++] = bmp[p + 1];
      raw[dst++] = bmp[p];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 2;   // color type: truecolor RGB
  ihdr[10] = 0;  // compression: deflate
  ihdr[11] = 0;  // filter method
  ihdr[12] = 0;  // interlace: none

  const png = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  return { png, width, height };
}
