// Minimal PNG reading and writing with Node's own zlib, so the skill needs no packages.
import { deflateSync, inflateSync, crc32 } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** → { width, height, data: RGBA bytes }. 8 or 16 bit, not interlaced. */
export function readPng(bytes) {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("PNG 파일이 아닙니다");
  let width, height, depth, type, palette, alpha;
  const idat = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const name = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (name === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      if (body[12]) throw new Error("인터레이스 PNG는 읽지 못합니다. 일반 PNG로 다시 저장하세요");
      if (depth !== 8 && depth !== 16) throw new Error(`${depth}비트 PNG는 읽지 못합니다. 8비트로 다시 저장하세요`);
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") alpha = body;
    else if (name === "IDAT") idat.push(body);
    at += length + 12;
  }
  const bpp = CHANNELS[type] * (depth / 8);
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const source = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= bpp ? lines[i - bpp] : 0;
      const b = y ? lines[i - stride] : 0;
      const c = y && x >= bpp ? lines[i - stride - bpp] : 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      lines[i] = source[x] + predicted;
    }
  }
  const data = new Uint8Array(width * height * 4);
  const step = depth / 8;
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const v = (n) => lines[s + n * step];
    let pixel;
    if (type === 6) pixel = [v(0), v(1), v(2), v(3)];
    else if (type === 2) pixel = [v(0), v(1), v(2), 255];
    else if (type === 0) pixel = [v(0), v(0), v(0), 255];
    else if (type === 4) pixel = [v(0), v(0), v(0), v(1)];
    else pixel = [palette[v(0) * 3], palette[v(0) * 3 + 1], palette[v(0) * 3 + 2], alpha?.[v(0)] ?? 255];
    data.set(pixel, i * 4);
  }
  return { width, height, data };
}

export function writePng({ width, height, data }) {
  const chunk = (name, body) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(name, 4, "latin1");
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
