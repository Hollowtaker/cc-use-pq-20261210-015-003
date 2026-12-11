import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  dispatchWorld, NORTH_BODY, SOUTH_BODY,
} from '../tests/dispatch-collection.js';
import { issueProof } from '../src/receipt/guide-proof.js';
import type { SmallParcelReport } from '../src/dispatch/small-parcel.js';

const here = dirname(fileURLToPath(import.meta.url));
const mainJs = join(here, '..', 'src', 'main.js');

function cli(cwd: string, args: string[]) {
  const run = spawnSync(process.execPath, [mainJs, ...args], {cwd, encoding: 'utf8'});
  if (run.status !== 0) {
    throw new Error('CLI 失败: ' + args.join(' ') + '\n' + run.stderr + run.stdout);
  }
  return JSON.parse(run.stdout) as Record<string, unknown>;
}

function cliExpectFailure(cwd: string, args: string[], pattern: RegExp) {
  const run = spawnSync(process.execPath, [mainJs, ...args], {cwd, encoding: 'utf8'});
  assert.notEqual(run.status, 0, '预期命令失败：' + args.join(' '));
  assert.match(run.stderr + run.stdout, pattern);
}

const world = dispatchWorld();
const root = mkdtempSync(join(tmpdir(), 'pq-dispatch-accept-'));
const warehouse = join(root, 'warehouse');
const offline = join(root, 'offline-machine');
mkdirSync(warehouse, {recursive: true});
mkdirSync(offline, {recursive: true});

try {
  // —— 库房侧：同组整包（大卷 + 跨卷影像卷 + 大量旁支）落盘 ——
  const editionPath = join(warehouse, 'edition.json');
  const indexPath = join(warehouse, 'group-index.json');
  writeFileSync(editionPath, JSON.stringify(world.edition));
  const index = world.parcels.map((parcel, i) => {
    const file = join(warehouse, parcel.label + '.gzt');
    writeFileSync(file, parcel.bytes);
    return {label: parcel.label, owner: parcel.owner, file};
  });
  writeFileSync(indexPath, JSON.stringify(index));
  const northReq = join(warehouse, 'north-request.json');
  const southReq = join(warehouse, 'south-request.json');
  writeFileSync(northReq, JSON.stringify(world.northRequest));
  writeFileSync(southReq, JSON.stringify(world.southRequest));

  // —— 按两处申请入口各发一份小件；第二份挪走必需的跨卷影像 ——
  const northPacket = join(offline, 'north-gate.gsp');
  const southPacket = join(offline, 'south-gate.gsp');
  const packNorth = cli(root, ['small-pack', editionPath, indexPath, northReq, northPacket]);
  const packSouth = cli(root, ['small-pack', editionPath, indexPath, southReq, southPacket]);
  assert.equal(packNorth.access, 'text-open');
  assert.equal(packSouth.access, 'record-only');

  // 三份目录归属变体与一份越界件直接由库房工具生成，送到离线端。
  writeFileSync(join(offline, 'makeup.gsp'), world.variants.makeup);
  writeFileSync(join(offline, 'wrong-edition.gsp'), world.variants.wrongEdition);
  writeFileSync(join(offline, 'corrupt.gsp'), world.variants.corrupt);
  writeFileSync(join(offline, 'scope-leak.gsp'), world.variants.scopeLeak);
  writeFileSync(join(offline, 'expected-catalog.json'), JSON.stringify(world.catalogFiles.expectedSouth));
  writeFileSync(join(offline, 'received-makeup.json'), JSON.stringify(world.catalogFiles.receivedMakeup));
  writeFileSync(join(offline, 'received-wrong.json'), JSON.stringify(world.catalogFiles.receivedWrongEdition));
  writeFileSync(join(offline, 'received-corrupt.json'), JSON.stringify(world.catalogFiles.receivedCorrupt));

  // 已经发行的旧版整包凭据（GPR1，内嵌整套来件）。
  const oldProof = issueProof(world.edition, world.parcels, ['north-gate', 'south-gate']);
  writeFileSync(join(offline, 'old-full-package.gpr'), oldProof);

  // 离线机器目录中只有收件产物，没有整包卷册、版面源文件或网络。
  const northBytes = readFileSync(northPacket);
  const southBytes = readFileSync(southPacket);
  assert.ok(northBytes.length * 4 <= world.groupBytes, '北门小件缩减不足四分之三');
  assert.ok(southBytes.length * 4 <= world.groupBytes, '南门小件缩减不足四分之三');
  assert.ok(!northBytes.includes(SOUTH_BODY), '北门小件含南门正文');
  assert.ok(!southBytes.includes(NORTH_BODY), '南门小件含北门正文');

  // —— 收件电脑独立复核（cwd 为离线目录，参数只用文件名）——
  const north = cli(offline, ['small-verify', 'north-gate.gsp']) as unknown as SmallParcelReport;
  const south = cli(offline, ['small-verify', 'south-gate.gsp']) as unknown as SmallParcelReport;
  assert.equal(north.access, 'text-open');
  assert.deepEqual(north.referenceGaps.map(r => r.volume + '/' + r.key), ['compendium/102']);
  assert.equal(south.access, 'record-only');
  assert.deepEqual(south.requiredBlockers.map(r => r.volume + '/' + r.key), ['cross-images/702']);
  assert.equal(north.withinThreeQuarters, true);
  assert.equal(south.withinThreeQuarters, true);

  const northRead = cli(offline, ['small-read', 'north-gate.gsp']) as {decoded: Array<{lines: string[]}>};
  assert.deepEqual(northRead.decoded[0]!.lines, [NORTH_BODY.toString('utf8')]);
  assert.ok(!JSON.stringify(northRead).includes('UNIQUE-SOUTH-BODY'));
  const southRead = cli(offline, ['small-read', 'south-gate.gsp']) as {decoded: Array<{kind: string; lines: string[]}>};
  assert.deepEqual(southRead.decoded.map(d => d.kind), ['chapter', 'caption']);
  assert.deepEqual(southRead.decoded[0]!.lines, [SOUTH_BODY.toString('utf8')]);

  // 必需影像缺失：只能记录阅读，导出影像被拒绝。
  cliExpectFailure(offline, ['small-media', 'south-gate.gsp', 'cross-images', '702', 'south-film.media'], /没有可导出/);
  cli(offline, ['reading-record', 'south-gate.gsp', 'offline-desk', 'reading-record.json', '1796966400000']);
  const record = JSON.parse(readFileSync(join(offline, 'reading-record.json'), 'utf8'));
  assert.equal(record.access, 'record-only');
  assert.equal(record.observer, 'offline-desk');
  assert.equal(record.chapter.key, 201);

  // 两份相似目录的归属三判。
  const makeupCheck = cli(offline, ['catalog-check', 'expected-catalog.json', 'received-makeup.json']) as {classification: string};
  const wrongCheck = cli(offline, ['catalog-check', 'expected-catalog.json', 'received-wrong.json']) as {classification: string};
  const corruptCheck = cli(offline, ['catalog-check', 'expected-catalog.json', 'received-corrupt.json']) as {classification: string};
  assert.equal(makeupCheck.classification, 'makeup');
  assert.equal(wrongCheck.classification, 'wrong-edition');
  assert.equal(corruptCheck.classification, 'corrupt');

  const makeup = cli(offline, ['small-verify', 'makeup.gsp']) as unknown as SmallParcelReport;
  const wrong = cli(offline, ['small-verify', 'wrong-edition.gsp']) as unknown as SmallParcelReport;
  const corrupt = cli(offline, ['small-verify', 'corrupt.gsp']) as unknown as SmallParcelReport;
  assert.equal(makeup.catalog.classification, 'makeup');
  assert.equal(makeup.access, 'complete');
  assert.equal(wrong.catalog.classification, 'wrong-edition');
  assert.equal(wrong.access, 'record-only');
  assert.equal(corrupt.catalog.classification, 'corrupt');
  assert.equal(corrupt.access, 'record-only');
  cliExpectFailure(offline, ['small-verify', 'scope-leak.gsp'], /未选入口的正文/);

  // 旧版整包凭据在同一台没有整包的机器上继续打开。
  const oldVerify = cli(offline, ['verify', 'old-full-package.gpr']) as {id?: string; claims: Array<{marker: string; status: string}>};
  assert.deepEqual(oldVerify.claims.map(c => c.marker), ['north-gate', 'south-gate']);
  assert.deepEqual(oldVerify.claims.map(c => c.status), ['ready', 'ready']);
  assert.ok(existsSync(join(offline, 'old-full-package.gpr')));

  console.log(JSON.stringify({
    groupBytes: world.groupBytes,
    parcels: {
      north: {file: 'north-gate.gsp', bytes: northBytes.length, ratio: north.ratio,
        reduction: north.savedRatio, access: north.access},
      south: {file: 'south-gate.gsp', bytes: southBytes.length, ratio: south.ratio,
        reduction: south.savedRatio, access: south.access},
    },
    catalogVerdicts: {makeup: makeupCheck.classification, wrongEdition: wrongCheck.classification, corrupt: corruptCheck.classification},
    packetVerdicts: {makeup: makeup.catalog.classification, wrongEdition: wrong.catalog.classification, corrupt: corrupt.catalog.classification},
    readingRecord: record.id,
    legacyProof: oldVerify.id ?? null,
    offlineMachine: offline,
    result: 'all assertions passed',
  }, null, 2));
} finally {
  rmSync(root, {recursive: true, force: true});
}
