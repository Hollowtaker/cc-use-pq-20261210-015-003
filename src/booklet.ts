import { createHash } from 'node:crypto';

const MARK = Buffer.from('GZT1');
const PREFIX = 8;
const ENTRY_HEADER = 38;
const CHECKSUM = 32;
const MAX_ENTRIES = 256;
const MAX_PAYLOAD = 64 * 1024;
export type SectionKind = 'chapter' | 'caption' | 'media';

const kinds = ['chapter', 'caption', 'media'] as const;
export interface Entry {
  key: number;
  kind: SectionKind;
  bytes: Buffer;
}
export type GuideEntry =
  | {key: number; kind: SectionKind; bytes: Buffer; state: 'ready'; offset: number}
  | {key: number; kind: SectionKind; state: 'damaged'; offset: number};

function validInt(n: number, limit: number, label: string) {
  if (!Number.isInteger(n) || n < 1 || n > limit) {
    throw new RangeError(label + ' 超出范围');
  }
  return n;
}

function hash(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest();
}

export function packVolume(revision: number, entries: Entry[]): Buffer {
  validInt(revision, 65535, '印刷版次');
  validInt(entries.length, MAX_ENTRIES, '条目数');
  const header = Buffer.alloc(PREFIX);
  MARK.copy(header);
  header.writeUInt16BE(revision, 4);
  header.writeUInt16BE(entries.length, 6);
  const ordered = [...entries].sort((a,b) => a.key - b.key);
  const blocks: Buffer[] = [header,hash(header)];
  let previous = 0;
  for (const entry of ordered) {
    validInt(entry.key, 65535, '条目号');
    validInt(entry.bytes.length, MAX_PAYLOAD, '条目长度');
    if (entry.key <= previous) {
      throw new RangeError('条目编号重复');
    }
    previous = entry.key;
    const index = kinds.indexOf(entry.kind);
    if (index < 0) {
      throw new RangeError('条目类别不受支持');
    }
    const record = Buffer.alloc(ENTRY_HEADER);
    record.writeUInt16BE(entry.key, 0);
    record.writeUIntBE(entry.bytes.length, 2, 3);
    record.writeUInt8(index, 5);
    hash(entry.bytes).copy(record, 6);
    blocks.push(record, hash(record), entry.bytes);
  }
  return Buffer.concat(blocks);
}

export function scanVolume(volume: Buffer): {revision: number; entries: GuideEntry[]} {
  if (volume.length < PREFIX+CHECKSUM || !volume.subarray(0, 4).equals(MARK)) {
    throw new RangeError('卷首标识不完整');
  }
  if (!hash(volume.subarray(0,PREFIX)).equals(volume.subarray(PREFIX,PREFIX+CHECKSUM))) {
    throw new RangeError('卷首摘要不符');
  }
  const revision = validInt(volume.readUInt16BE(4), 65535, '印刷版次');
  const count = validInt(volume.readUInt16BE(6), MAX_ENTRIES, '条目数');
  const entries: GuideEntry[] = [];
  let offset = PREFIX+CHECKSUM;
  let previous = 0;
  for (let i = 0; i < count; i++) {
    if (volume.length - offset < ENTRY_HEADER+CHECKSUM) {
      throw new RangeError('条目头截断，字节位置 ' + offset);
    }
    const markEnd = offset+ENTRY_HEADER;
    if (!hash(volume.subarray(offset,markEnd)).equals(volume.subarray(markEnd,markEnd+CHECKSUM))) {
      throw new RangeError('条目头摘要不符，不能定位下一条，字节位置 ' + offset);
    }
    const key = volume.readUInt16BE(offset);
    const length = validInt(volume.readUIntBE(offset + 2, 3), MAX_PAYLOAD, '条目长度');
    const kind = kinds[volume[offset + 5]!];
    if (key <= previous || !kind) {
      throw new RangeError('条目编号或类别不合法，字节位置 ' + offset);
    }
    previous = key;
    const start = markEnd + CHECKSUM;
    const end = start + length;
    if (end > volume.length) {
      throw new RangeError('条目内容未收全，字节位置 ' + start);
    }
    const body = volume.subarray(start, end);
    const identity = {key, kind, offset: start};
    entries.push(hash(body).equals(volume.subarray(offset + 6, markEnd))
      ? {...identity, bytes: Buffer.from(body), state: 'ready'}
      : {...identity, state: 'damaged'});
    offset = end;
  }
  if (offset !== volume.length) {
    throw new RangeError('索引末尾仍有未登记的字节');
  }
  return {revision, entries};
}
