import assert from 'node:assert/strict';
import test from 'node:test';
import { packVolume, scanVolume } from '../src/booklet.js';

const chapter = {key: 3, kind: 'chapter' as const, bytes: Buffer.from('序言')};
const media = {key: 18, kind: 'media' as const, bytes: Buffer.from([10,20,30,40])};
const last = {key: 99, kind: 'caption' as const, bytes: Buffer.from('桥影')};

test('跨类别条目按印刷版次和目录编号恢复', () => {
  const opened = scanVolume(packVolume(15,[last,chapter,media]));
  assert.equal(opened.revision,15);
  assert.deepEqual(opened.entries.map(x=>x.key),[3,18,99]);
  const content = opened.entries.map(x=>x.state==='ready' && x.bytes);
  assert.deepEqual(content,[chapter.bytes,media.bytes,last.bytes]);
});

test('正文摘要不符时仍读出有明确边界的后续条目', () => {
  const volume = packVolume(15,[chapter,media,last]);
  const before = scanVolume(volume);
  volume[before.entries[1]!.offset] ^= 4;
  const after = scanVolume(volume);
  assert.deepEqual(after.entries.map(x=>x.state),['ready','damaged','ready']);
  assert.deepEqual(before.entries[2],after.entries[2]);
});

test('收件截断及未登记的尾随字节均有明确拒绝结果', () => {
  const volume = packVolume(15,[chapter,media,last]);
  assert.throws(()=>scanVolume(volume.subarray(0,-1)),/未收全/);
  assert.throws(()=>scanVolume(Buffer.concat([volume,Buffer.from([0])])),/未登记/);
  assert.throws(()=>packVolume(15,[chapter,chapter]),/重复/);
});
