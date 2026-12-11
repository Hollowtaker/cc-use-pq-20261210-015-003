import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dispatchWorld, NORTH_BODY, NORTH_CAPTION, NORTH_FILM, SOUTH_BODY, SOUTH_CAPTION, SOUTH_FILM,
} from './dispatch-collection.js';
import {
  issueSmallParcel, verifySmallParcel, readSmallText, readSmallMedia, recordReading,
  SMALL_MARK, type SmallParcelReport,
} from '../src/dispatch/small-parcel.js';
import { reconcileCatalogs } from '../src/dispatch/reconcile.js';
import { issueProof, verifyProof } from '../src/receipt/guide-proof.js';
import { openCredential } from '../src/receipt/credential.js';
import { collection } from './collection.js';
import { run } from '../src/main.js';

test('两份入口小件都较同组整包少传至少四分之三，且互不携带对方正文', () => {
  const world = dispatchWorld();
  const north = issueSmallParcel(world.edition, world.parcels, world.northRequest);
  const south = issueSmallParcel(world.edition, world.parcels, world.southRequest);
  assert.ok(north.subarray(0, 4).equals(SMALL_MARK));
  for (const [name, packet] of [['north-gate', north], ['south-gate', south]] as const) {
    assert.ok(packet.length > 0);
    assert.ok(packet.length * 4 <= world.groupBytes,
      name + ' 小件 ' + packet.length + ' 字节未达到整包 ' + world.groupBytes + ' 的四分之一');
    assert.ok(verifySmallParcel(packet).withinThreeQuarters);
  }
  // 确定性：同样的整包与申请产生逐字节相同的小件。
  assert.deepEqual(issueSmallParcel(world.edition, world.parcels, world.northRequest), north);
  assert.deepEqual(issueSmallParcel(world.edition, world.parcels, world.southRequest), south);
  // 原始字节层面也找不到未选入口的正文（信封内只有摘要元数据）。
  assert.ok(north.includes(NORTH_BODY));
  assert.ok(north.includes(NORTH_CAPTION) === false, '北门小件不应含被挪走的参考图注正文');
  assert.ok(!north.includes(SOUTH_BODY));
  assert.ok(south.includes(SOUTH_BODY));
  assert.ok(!south.includes(NORTH_BODY));
  assert.ok(!south.includes(SOUTH_FILM), '南门小件应已挪走必需跨卷影像');
});

test('缺少本站仅供参考的图注时北门仍开放正文，结论为 text-open', () => {
  const world = dispatchWorld();
  const north = issueSmallParcel(world.edition, world.parcels, world.northRequest);
  const report = verifySmallParcel(north);
  assert.equal(report.marker, 'north-gate');
  assert.equal(report.access, 'text-open');
  assert.equal(report.canReadText, true);
  assert.equal(report.canGuide, true);
  assert.deepEqual(report.referenceGaps.map(row => row.volume + '/' + row.key), ['compendium/102']);
  assert.deepEqual(report.requiredBlockers, []);
  const caption = report.resources.find(row => row.key === 102)!;
  assert.equal(caption.necessity, 'reference');
  assert.equal(caption.verdict, 'missing');
  const film = report.resources.find(row => row.key === 701)!;
  assert.equal(film.verdict, 'consistent');
  assert.equal(film.state, 'ready');
  const text = readSmallText(north);
  assert.deepEqual(text.decoded.map(row => row.kind), ['chapter']);
  assert.deepEqual(text.decoded[0]!.lines, [NORTH_BODY.toString('utf8')]);
  assert.equal(text.unavailable[0]?.volume, 'compendium');
  assert.equal(text.unavailable[0]?.key, 102);
});

test('缺少导览必需的跨卷影像时南门只能记录阅读，正文与图注仍可读但影像不可导出', () => {
  const world = dispatchWorld();
  const south = issueSmallParcel(world.edition, world.parcels, world.southRequest);
  const report = verifySmallParcel(south);
  assert.equal(report.access, 'record-only');
  assert.equal(report.canReadText, true);
  assert.equal(report.canGuide, false);
  assert.deepEqual(report.requiredBlockers.map(row => row.volume + '/' + row.key + ':' + row.verdict),
    ['cross-images/702:missing']);
  const text = readSmallText(south);
  assert.deepEqual(text.decoded.map(row => [row.kind, row.lines]), [
    ['chapter', [SOUTH_BODY.toString('utf8')]],
    ['caption', [SOUTH_CAPTION.toString('utf8')]],
  ]);
  assert.throws(() => readSmallMedia(south, 'cross-images', 702), /没有可导出/);
  const record = recordReading(report, 'attendant-li');
  assert.equal(record.kind, 'reading-record');
  assert.equal(record.packet, report.id);
  assert.equal(record.marker, 'south-gate');
  assert.equal(record.access, 'record-only');
  assert.equal(record.observer, 'attendant-li');
  assert.match(record.id, /^[a-f0-9]{64}$/);
  assert.throws(() => recordReading(report, 'bad observer!'), /标识/);
  // 记录内容自身可复算摘要。
  const {id, ...body} = record;
  assert.equal(id, createHash('sha256').update(JSON.stringify(body)).digest('hex'));
});

test('不缺件的完整小件为 complete，并可离线导出跨卷影像', () => {
  const world = dispatchWorld();
  const northFull = issueSmallParcel(world.edition, world.parcels, world.northCompleteRequest);
  const southFull = issueSmallParcel(world.edition, world.parcels, world.southCompleteRequest);
  assert.equal(verifySmallParcel(northFull).access, 'complete');
  assert.equal(verifySmallParcel(southFull).access, 'complete');
  assert.deepEqual(readSmallMedia(northFull, 'cross-images', 701), NORTH_FILM);
  assert.deepEqual(readSmallMedia(southFull, 'cross-images', 702), SOUTH_FILM);
  assert.throws(() => readSmallMedia(northFull, 'cross-images', 702), /没有可导出/);
});

test('两份相似目录的归属差异被辨清为本版补交、错版或损坏', () => {
  const world = dispatchWorld();
  const makeup = verifySmallParcel(world.variants.makeup);
  const makeupRow = makeup.catalog.rows.find(row => row.expected.key === 702)!;
  assert.equal(makeupRow.verdict, 'makeup');
  assert.match(makeupRow.reason, /本版补交/);
  assert.equal(makeup.catalog.classification, 'makeup');
  assert.equal(makeup.resources.find(row => row.key === 702)?.state, 'makeup');
  assert.equal(makeup.access, 'complete', '摘要一致的本版补交应被接受，不阻断入口');

  const wrong = verifySmallParcel(world.variants.wrongEdition);
  assert.equal(wrong.catalog.rows.find(row => row.expected.key === 702)!.verdict, 'wrong-edition');
  assert.match(wrong.catalog.rows.find(row => row.expected.key === 702)!.reason, /错版/);
  assert.equal(wrong.catalog.classification, 'wrong-edition');
  assert.equal(wrong.access, 'record-only');

  const corrupt = verifySmallParcel(world.variants.corrupt);
  assert.equal(corrupt.catalog.rows.find(row => row.expected.key === 702)!.verdict, 'corrupt');
  assert.match(corrupt.catalog.rows.find(row => row.expected.key === 702)!.reason, /损坏/);
  assert.equal(corrupt.catalog.classification, 'corrupt');
  assert.equal(corrupt.access, 'record-only');

  const files = world.catalogFiles;
  assert.equal(reconcileCatalogs(files.expectedSouth, files.receivedMakeup).classification, 'makeup');
  assert.equal(reconcileCatalogs(files.expectedSouth, files.receivedWrongEdition).classification, 'wrong-edition');
  assert.equal(reconcileCatalogs(files.expectedSouth, files.receivedCorrupt).classification, 'corrupt');
});

test('夹带未选入口正文或信封被篡改时小件被拒绝', () => {
  const world = dispatchWorld();
  assert.throws(() => verifySmallParcel(world.variants.scopeLeak), /未选入口的正文/);
  const north = issueSmallParcel(world.edition, world.parcels, world.northRequest);
  const tampered = Buffer.from(north);
  tampered[tampered.length - 1]! ^= 0x01;
  assert.throws(() => verifySmallParcel(tampered), /整体摘要/);
  assert.throws(() => verifySmallParcel(north.subarray(0, north.length - 12)), /整体摘要|截断|长度/);
  assert.throws(() => verifySmallParcel(Buffer.from('GPR1' + north.subarray(4))), /摘要|版本/);
});

test('旧版 GPR1 整包凭据仍可独立打开，统一路由器按魔数分派', () => {
  const legacy = collection(8);
  const gpr = issueProof(legacy.edition, legacy.parcels, ['old-lane', 'old-market']);
  const reopened = verifyProof(gpr);
  assert.deepEqual(reopened.claims.map(claim => claim.marker), ['old-lane', 'old-market']);
  const routed = openCredential(gpr);
  assert.equal(routed.format, 'GPR1');
  const world = dispatchWorld();
  const gsp = issueSmallParcel(world.edition, world.parcels, world.southRequest);
  const routedSmall = openCredential(gsp);
  assert.equal(routedSmall.format, 'GSP1');
  if (routedSmall.format === 'GSP1') {
    assert.equal(routedSmall.report.access, 'record-only');
  }
});

test('公开命令可在只剩小件与旧凭据的目录里完成复核和阅读', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pq-dispatch-cli-'));
  try {
    const world = dispatchWorld();
    const editionPath = join(dir, 'edition.json');
    const indexPath = join(dir, 'group-index.json');
    const northReqPath = join(dir, 'north-request.json');
    const southReqPath = join(dir, 'south-request.json');
    const northPacket = join(dir, 'north.gsp');
    const southPacket = join(dir, 'south.gsp');
    await writeFile(editionPath, JSON.stringify(world.edition));
    const index = world.parcels.map((parcel, i) => {
      const file = join(dir, 'volume-' + i + '.gzt');
      return {label: parcel.label, owner: parcel.owner, file};
    });
    await Promise.all(world.parcels.map((parcel, i) => writeFile(index[i]!.file, parcel.bytes)));
    await writeFile(indexPath, JSON.stringify(index));
    await writeFile(northReqPath, JSON.stringify(world.northRequest));
    await writeFile(southReqPath, JSON.stringify(world.southRequest));

    const packNorth = await run('small-pack', [editionPath, indexPath, northReqPath, northPacket]) as {bytes: number; access: string};
    assert.equal(packNorth.access, 'text-open');
    const packSouth = await run('small-pack', [editionPath, indexPath, southReqPath, southPacket]) as {bytes: number; access: string};
    assert.equal(packSouth.access, 'record-only');

    // 模拟没有整包的机器：删掉全部源卷与版面、申请文件，只留小件。
    await Promise.all(index.map(row => rm(row.file)));
    await rm(editionPath);
    await rm(indexPath);
    await rm(northReqPath);
    await rm(southReqPath);

    const northReport = await run('small-verify', [northPacket]) as SmallParcelReport;
    assert.equal(northReport.access, 'text-open');
    const southReport = await run('verify', [southPacket]) as SmallParcelReport;
    assert.equal(southReport.access, 'record-only');
    const reading = await run('small-read', [northPacket]) as {decoded: Array<{lines: string[]}>};
    assert.deepEqual(reading.decoded[0]!.lines, [NORTH_BODY.toString('utf8')]);

    const recordPath = join(dir, 'reading.json');
    const recordResult = await run('reading-record', [southPacket, 'cli-desk', recordPath]) as {id: string};
    const savedRecord = JSON.parse(await readFile(recordPath, 'utf8'));
    assert.equal(savedRecord.observer, 'cli-desk');
    assert.equal(savedRecord.id, recordResult.id);

    const mediaOut = join(dir, 'south-702.media');
    await assert.rejects(run('small-media', [southPacket, 'cross-images', '702', mediaOut]), /没有可导出/);

    // 目录对照命令。
    const expectedPath = join(dir, 'expected.json');
    const makeupPath = join(dir, 'makeup-catalog.json');
    await writeFile(expectedPath, JSON.stringify(world.catalogFiles.expectedSouth));
    await writeFile(makeupPath, JSON.stringify(world.catalogFiles.receivedMakeup));
    const check = await run('catalog-check', [expectedPath, makeupPath]) as {classification: string};
    assert.equal(check.classification, 'makeup');

    // 旧版整包凭据：把 GPR1 凭据放进同一“离线目录”，verify 仍可打开。
    const legacy = collection(8);
    const oldProofPath = join(dir, 'old-full.gpr');
    await writeFile(oldProofPath, issueProof(legacy.edition, legacy.parcels, ['old-lane', 'old-market']));
    const oldResult = await run('verify', [oldProofPath]) as {claims: Array<{marker: string}>};
    assert.deepEqual(oldResult.claims.map(c => c.marker), ['old-lane', 'old-market']);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
