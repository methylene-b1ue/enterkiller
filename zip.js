// docx에 필요한 범위의 ZIP 읽기/쓰기. 압축은 브라우저 내장 스트림을 쓴다.
// 바꾸지 않는 항목은 압축된 바이트를 그대로 옮긴다.

export class ZipError extends Error {}

const MAX_TOTAL = 300 * 1024 * 1024; // 압축 폭탄 방지
const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const floor = Math.max(0, end - 0xffff);
  while (end >= floor && view.getUint32(end, true) !== SIG_END) end -= 1;
  if (end < floor || end < 0) throw new ZipError('ZIP 끝 레코드가 없음');

  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  if (count === 0xffff || pos === 0xffffffff) throw new ZipError('ZIP64는 지원하지 않음');

  const entries = [];
  const names = new Set();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || view.getUint32(pos, true) !== SIG_CENTRAL) {
      throw new ZipError('ZIP 목록이 손상됨');
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const local = view.getUint32(pos + 42, true);
    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLength);
    const name = new TextDecoder().decode(nameBytes);

    if (flags & 1) throw new ZipError('암호화된 ZIP');
    if (method !== 0 && method !== 8) throw new ZipError('지원하지 않는 압축 방식');
    if (names.has(name)) throw new ZipError('중복된 항목');
    names.add(name);
    total += size;
    if (total > MAX_TOTAL) throw new ZipError('압축을 푼 크기가 너무 큼');

    if (local + 30 > end || view.getUint32(local, true) !== SIG_LOCAL) {
      throw new ZipError('ZIP 항목이 손상됨');
    }
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (dataStart + compSize > end) throw new ZipError('ZIP 항목이 잘림');

    entries.push({
      name, nameBytes, flags, method, size,
      time: view.getUint16(pos + 12, true),
      date: view.getUint16(pos + 14, true),
      crc: view.getUint32(pos + 16, true),
      data: bytes.subarray(dataStart, dataStart + compSize),
    });
    pos += 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
  }
  return entries;
}

async function pump(bytes, transform, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new ZipError('선언된 크기보다 큰 항목');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** 압축을 풀고 크기와 CRC를 확인한다. */
export async function extract(entry) {
  let out = entry.data;
  if (entry.method === 8) {
    const inflater = new DecompressionStream('deflate-raw');
    try {
      out = await pump(entry.data, inflater, entry.size);
    } catch (error) {
      if (error instanceof ZipError) throw error;
      throw new ZipError(`압축 해제 실패: ${entry.name}`);
    }
  }
  if (out.length !== entry.size || crc32(out) !== entry.crc) {
    throw new ZipError(`내용이 손상됨: ${entry.name}`);
  }
  return out;
}

export async function replaceContent(entry, content) {
  const data = await pump(content, new CompressionStream('deflate-raw'), Infinity);
  return { ...entry, method: 8, size: content.length, crc: crc32(content), data };
}

export function writeZip(entries) {
  const localSize = entries.reduce((n, e) => n + 30 + e.nameBytes.length + e.data.length, 0);
  const centralSize = entries.reduce((n, e) => n + 46 + e.nameBytes.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (v) => { view.setUint16(pos, v, true); pos += 2; };
  const u32 = (v) => { view.setUint32(pos, v, true); pos += 4; };
  const put = (b) => { out.set(b, pos); pos += b.length; };
  // 크기를 헤더에 직접 쓰므로 data descriptor 비트(3)는 끈다.
  const common = (e) => {
    u16(20); u16(e.flags & ~8); u16(e.method); u16(e.time); u16(e.date);
    u32(e.crc); u32(e.data.length); u32(e.size); u16(e.nameBytes.length);
  };

  const offsets = entries.map((e) => {
    const offset = pos;
    u32(SIG_LOCAL); common(e); u16(0); put(e.nameBytes); put(e.data);
    return offset;
  });
  const centralStart = pos;
  entries.forEach((e, i) => {
    u32(SIG_CENTRAL); u16(20); common(e);
    u16(0); u16(0); u16(0); u16(0); u32(0); u32(offsets[i]); put(e.nameBytes);
  });
  u32(SIG_END); u16(0); u16(0); u16(entries.length); u16(entries.length);
  u32(centralSize); u32(centralStart); u16(0);
  return out;
}
