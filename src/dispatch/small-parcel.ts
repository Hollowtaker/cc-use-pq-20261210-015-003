import { fingerprint, labelOf, readEdition, type Edition, type Link, type Necessity, type PrintEntry } from '../edition/manifest.js';
import { packVolume, scanVolume, type Entry } from '../booklet.js';
import { buildGuide, byMarker, extractMedia, type Guide } from '../reader/navigation.js';
import { visibleText } from '../reader/reader-desk.js';
import type { Parcel } from '../catalog/stock.js';
import { MAX_BYTES, MAX_SHIPMENTS } from '../catalog/stock.js';
import { reconcileCatalogs, type Catalog, type CatalogVerdict, type ReconcileResult } from './reconcile.js';

/**
 * 小件（按单个纸本入口裁剪的交接包）。
 *
 * 外层 GSP1 信封与 GPR1 凭据同样以整包 sha256 收尾；信封内是一份 JSON 申请目录
 * 加若干“裁剪卷”（按来源卷重新打包的 GZT1 卷册，只含本入口闭包内的条目）。
 * 收件端只凭小件本身即可复算：每个入口应得的正文、图注、跨卷影像是否齐备、
 * 摘要是否一致，以及目录归属差异属于本版补交、错版还是损坏。
 */
export const SMALL_MARK = Buffer.from('GSP1');
const HASH = 32;
const MAX_DOC = 512_000;
export const SMALL_CAP = MAX_BYTES + MAX_DOC + MAX_SHIPMENTS * 128 + 128;

export type SmallAccess = 'complete' | 'text-open' | 'record-only' | 'blocked';

export interface SmallRequest {
  marker: string;
  group?: string;
  /** 显式从本份交接中挪走的闭包条目，形如 volume/key。 */
  omit?: string[];
  /** 对申请目录中条目的必要性覆盖。 */
  policies?: Record<string, Necessity>;
}

export interface GroupInventoryRow {
  label: string;
  owner: string;
  bytes: number;
  fingerprint: string;
}

interface SmallDoc {
  format: 'GSP1';
  version: 1;
  group: string;
  revision: number;
  marker: string;
  pages: {from: number; through: number};
  edition: Edition;
  entrance: PrintEntry;
  policies: Record<string, Necessity>;
  catalog: {revision: number; items: Array<Link & {necessity: Necessity}>};
  groupInventory: GroupInventoryRow[];
  groupBytes: number;
  omitted: string[];
  slices: GroupInventoryRow[];
}

export interface ReadingRecord {
  kind: 'reading-record';
  version: 1;
  packet: string;
  group: string;
  revision: number;
  marker: string;
  chapter: {volume: string; key: number; digest: string};
  access: SmallAccess;
  limitations: string[];
  observer: string;
  recordedAt?: number;
  id: string;
}

export type ReadingRecordDraft = Omit<ReadingRecord, 'observer' | 'id' | 'recordedAt'>;

export interface SmallResourceReport {
  volume: string;
  key: number;
  kind: Link['kind'];
  digest: string;
  necessity: Necessity;
  verdict: CatalogVerdict;
  state: string;
  actualDigest: string | null;
  length: number | null;
  verified: boolean;
}

export interface SmallParcelReport {
  format: 'GSP1';
  id: string;
  group: string;
  revision: number;
  marker: string;
  pages: {from: number; through: number};
  bytes: number;
  declaredGroupBytes: number;
  ratio: number | null;
  savedRatio: number | null;
  /** 小件字节是否不超过同组整包的四分之一（即至少少传四分之三）。 */
  withinThreeQuarters: boolean;
  access: SmallAccess;
  canReadText: boolean;
  canGuide: boolean;
  resources: SmallResourceReport[];
  referenceGaps: Array<Pick<SmallResourceReport, 'volume' | 'key' | 'kind' | 'state'>>;
  requiredBlockers: Array<Pick<SmallResourceReport, 'volume' | 'key' | 'kind' | 'state' | 'verdict'>>;
  catalog: ReconcileResult;
  scope: {
    selectedMain: {volume: string; key: number; digest: string};
    embeddedChapters: Array<{volume: string; key: number; digest: string; state: string}>;
    leaks: string[];
  };
  issues: Guide['stock']['issues'];
  slices: GroupInventoryRow[];
  groupInventory: GroupInventoryRow[];
  omitted: string[];
  readingRecord: ReadingRecordDraft | null;
}

class FrameReader {
  private at = 0;
  constructor(private readonly value: Buffer) {}

  cut(size: number) {
    if (!Number.isInteger(size) || size < 0 || size > this.value.length - this.at) {
      throw new RangeError('小件在字节位置 ' + this.at + ' 截断');
    }
    const bytes = this.value.subarray(this.at, this.at + size);
    this.at += size;
    return bytes;
  }

  word() {
    return this.cut(4).readUInt32BE();
  }

  octet() {
    return this.cut(1)[0]!;
  }

  name() {
    const size = this.octet();
    if (size < 1 || size > 32) {
      throw new RangeError('小件中的卷名尺寸无效');
    }
    return labelOf(new TextDecoder('utf-8', {fatal: true}).decode(this.cut(size)));
  }

  done() {
    if (this.at !== this.value.length) {
      throw new RangeError('小件包含未登记的额外字节');
    }
  }
}

function u32(n: number) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(n);
  return size;
}

function nameBytes(value: string) {
  const bytes = Buffer.from(labelOf(value), 'ascii');
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

const compareParcels = (a: Parcel, b: Parcel) =>
  a.label.localeCompare(b.label, 'en') || a.owner.localeCompare(b.owner, 'en')
  || Buffer.compare(a.bytes, b.bytes);

export function linkKey(link: Pick<Link, 'volume' | 'key'>) {
  return link.volume + '/' + link.key;
}

/** 必要性解析：申请覆盖 > 版面登记 > 类目默认（正文/影像必需，图注仅供参考）。 */
export function necessityOf(link: Link, policies: Record<string, Necessity> = {}): Necessity {
  return policies[linkKey(link)] ?? link.necessity
    ?? (link.kind === 'caption' ? 'reference' : 'required');
}

export function readSmallRequest(value: unknown): SmallRequest {
  if (typeof value !== 'object' || value === null) {
    throw new RangeError('小件申请不是有效对象');
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.marker !== 'string') {
    throw new RangeError('小件申请缺少入口号');
  }
  labelOf(raw.marker);
  const request: SmallRequest = {marker: raw.marker};
  if (raw.group !== undefined) {
    if (typeof raw.group !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(raw.group)) {
      throw new RangeError('小件组号无效');
    }
    request.group = raw.group;
  }
  if (raw.omit !== undefined) {
    if (!Array.isArray(raw.omit) || raw.omit.length > 64
        || raw.omit.some(item => typeof item !== 'string'
          || !/^[a-z][a-z0-9-]{0,31}\/\d{1,5}$/.test(item))) {
      throw new RangeError('小件剔除清单必须是 volume/key 列表');
    }
    request.omit = raw.omit.map(item => item as string);
  }
  if (raw.policies !== undefined) {
    if (typeof raw.policies !== 'object' || raw.policies === null || Array.isArray(raw.policies)) {
      throw new RangeError('小件必要性策略无效');
    }
    const policies: Record<string, Necessity> = {};
    for (const [key, policy] of Object.entries(raw.policies as Record<string, unknown>)) {
      if (!/^[a-z][a-z0-9-]{0,31}\/\d{1,5}$/.test(key) || (policy !== 'required' && policy !== 'reference')) {
        throw new RangeError('小件必要性策略包含无效条目：' + key);
      }
      if (Object.keys(policies).length >= 64) {
        throw new RangeError('小件必要性策略条数超限');
      }
      policies[key] = policy;
    }
    request.policies = policies;
  }
  return request;
}

function assertParcels(parcels: Parcel[]) {
  if (!Array.isArray(parcels) || !parcels.length || parcels.length > MAX_SHIPMENTS) {
    throw new RangeError('整包卷册数不符合限制');
  }
  let remaining = MAX_BYTES;
  for (const parcel of parcels) {
    if (!parcel || typeof parcel.label !== 'string' || typeof parcel.owner !== 'string'
        || !Buffer.isBuffer(parcel.bytes) || parcel.bytes.length > remaining) {
      throw new RangeError('整包卷册字节超出限制或形状无效');
    }
    remaining -= parcel.bytes.length;
  }
}

/** 从同组整包中按入口闭包抽取条目，按来源卷重新打包成裁剪卷。 */
export function collectSlices(edition: Edition, parcels: Parcel[], request: SmallRequest) {
  assertParcels(parcels);
  const stop = edition.starts.find(row => row.marker === request.marker);
  if (!stop) {
    throw new RangeError('版面中没有申请入口：' + request.marker);
  }
  const closure = [stop.main, ...stop.supporting];
  const closureKeys = new Set(closure.map(linkKey));
  const omittedSet = new Set(request.omit ?? []);
  for (const key of omittedSet) {
    if (!closureKeys.has(key)) {
      throw new RangeError('剔除项不属于本入口应当收到的清单：' + key);
    }
  }
  const declaredOwner = new Map(edition.volumes.map(row => [row.label, row.owner]));
  const sourceByLabel = new Map<string, Parcel>();
  for (const parcel of parcels) {
    if (!sourceByLabel.has(parcel.label)) {
      sourceByLabel.set(parcel.label, parcel);
    }
  }
  const picked = new Map<string, {owner: string; entries: Entry[]}>();
  for (const link of closure) {
    const key = linkKey(link);
    if (omittedSet.has(key)) {
      continue;
    }
    const source = sourceByLabel.get(link.volume);
    if (!source) {
      throw new RangeError('整包中找不到入口所需卷册：' + link.volume);
    }
    if (source.owner !== declaredOwner.get(link.volume)) {
      throw new RangeError('卷册归属值守台与版面登记不符：' + link.volume);
    }
    const opened = scanVolume(source.bytes);
    const entry = opened.entries.find(row => row.key === link.key);
    if (!entry) {
      throw new RangeError('整包卷册缺少入口条目：' + key);
    }
    if (entry.kind !== link.kind) {
      throw new RangeError('整包条目类目与版面不符：' + key);
    }
    if (entry.state !== 'ready') {
      throw new RangeError('整包条目已损坏，不能封装小件：' + key);
    }
    if (fingerprint(entry.bytes) !== link.digest) {
      throw new RangeError('整包条目摘要与本版目录不符：' + key);
    }
    const group = picked.get(link.volume) ?? {owner: source.owner, entries: []};
    group.entries.push({key: link.key, kind: link.kind, bytes: Buffer.from(entry.bytes)});
    picked.set(link.volume, group);
  }
  const slices: Parcel[] = [...picked.entries()].map(([label, group]) => ({
    label, owner: group.owner, bytes: packVolume(edition.revision, group.entries),
  }));
  const groupInventory: GroupInventoryRow[] = parcels
    .map(parcel => ({label: parcel.label, owner: parcel.owner, bytes: parcel.bytes.length,
      fingerprint: fingerprint(parcel.bytes)}))
    .sort((a, b) => a.label.localeCompare(b.label, 'en') || a.owner.localeCompare(b.owner, 'en'));
  const groupBytes = parcels.reduce((sum, parcel) => sum + parcel.bytes.length, 0);
  return {slices, omitted: [...omittedSet].sort(), groupInventory, groupBytes};
}

export interface PackSmallInput {
  edition: Edition;
  marker: string;
  /** 已打包好的裁剪卷（GZT1 字节）；变体场景可传入错版或损坏卷。 */
  slices: Parcel[];
  request?: SmallRequest;
  groupBytes?: number;
  groupInventory?: GroupInventoryRow[];
  omitted?: string[];
}

/** 把申请目录与若干裁剪卷封装成 GSP1 小件（确定性输出）。 */
export function packSmallParcel(input: PackSmallInput): Buffer {
  const edition = readEdition(input.edition);
  const request = readSmallRequest(input.request ?? {marker: input.marker});
  if (request.marker !== input.marker) {
    throw new RangeError('小件入口号在申请与封装参数中不一致');
  }
  const stop = edition.starts.find(row => row.marker === request.marker);
  if (!stop) {
    throw new RangeError('版面中没有申请入口：' + request.marker);
  }
  assertParcels(input.slices);
  const policies = request.policies ?? {};
  const catalogItems = [stop.main, ...stop.supporting].map(link => ({
    ...link, necessity: necessityOf(link, policies),
  }));
  const ordered = [...input.slices].sort(compareParcels);
  const slicesMeta: GroupInventoryRow[] = ordered.map(slice => ({
    label: slice.label, owner: slice.owner, bytes: slice.bytes.length,
    fingerprint: fingerprint(slice.bytes),
  }));
  const omitted = request.omit ?? input.omitted ?? [];
  const doc: SmallDoc = {
    format: 'GSP1',
    version: 1,
    group: request.group ?? ('group-' + edition.revision),
    revision: edition.revision,
    marker: stop.marker,
    pages: {from: stop.from, through: stop.through},
    edition,
    entrance: stop,
    policies,
    catalog: {revision: edition.revision, items: catalogItems},
    groupInventory: input.groupInventory ?? [],
    groupBytes: input.groupBytes ?? 0,
    omitted: [...omitted].sort(),
    slices: slicesMeta,
  };
  const docBytes = Buffer.from(JSON.stringify(doc), 'utf8');
  if (docBytes.length > MAX_DOC) {
    throw new RangeError('小件申请目录过大');
  }
  const chunks: Buffer[] = [SMALL_MARK, u32(docBytes.length), docBytes, Buffer.from([ordered.length])];
  for (const slice of ordered) {
    chunks.push(nameBytes(slice.label), nameBytes(slice.owner), u32(slice.bytes.length),
      Buffer.from(fingerprint(slice.bytes), 'hex'), slice.bytes);
  }
  const body = Buffer.concat(chunks);
  if (body.length + HASH > SMALL_CAP) {
    throw new RangeError('小件超出传递限制');
  }
  return Buffer.concat([body, Buffer.from(fingerprint(body), 'hex')]);
}

/** 库房常规发件：从同组整包抽取本入口闭包，生成两份小件之一。 */
export function issueSmallParcel(edition: Edition, parcels: Parcel[], request: SmallRequest): Buffer {
  const normalizedEdition = readEdition(edition);
  const normalizedRequest = readSmallRequest(request);
  const collected = collectSlices(normalizedEdition, parcels, normalizedRequest);
  return packSmallParcel({
    edition: normalizedEdition,
    marker: normalizedRequest.marker,
    slices: collected.slices,
    request: normalizedRequest,
    groupBytes: collected.groupBytes,
    groupInventory: collected.groupInventory,
    omitted: collected.omitted,
  });
}

interface ParsedSmall {
  doc: SmallDoc;
  slices: Parcel[];
}

function parseSmallPacket(value: Buffer): ParsedSmall {
  if (value.length < SMALL_MARK.length + HASH || value.length > SMALL_CAP) {
    throw new RangeError('小件长度无效');
  }
  const body = value.subarray(0, -HASH);
  if (fingerprint(body) !== value.subarray(-HASH).toString('hex')) {
    throw new RangeError('小件整体摘要不符');
  }
  const reader = new FrameReader(body);
  if (!reader.cut(SMALL_MARK.length).equals(SMALL_MARK)) {
    throw new RangeError('小件格式版本未知');
  }
  const docLength = reader.word();
  if (docLength > MAX_DOC) {
    throw new RangeError('小件目录超出限制');
  }
  const doc = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(reader.cut(docLength))) as SmallDoc;
  const count = reader.octet();
  if (count < 1 || count > MAX_SHIPMENTS) {
    throw new RangeError('小件内裁剪卷数量无效');
  }
  const slices: Parcel[] = [];
  let remaining = MAX_BYTES;
  for (let i = 0; i < count; i++) {
    const label = reader.name();
    const owner = reader.name();
    const size = reader.word();
    if (size > remaining) {
      throw new RangeError('小件内裁剪卷字节数超限');
    }
    remaining -= size;
    const digest = reader.cut(HASH);
    const bytes = Buffer.from(reader.cut(size));
    if (fingerprint(bytes) !== digest.toString('hex')) {
      throw new RangeError('小件内裁剪卷的原字节摘要不符');
    }
    const row: Parcel = {label, owner, bytes};
    if (slices.length && compareParcels(slices.at(-1)!, row) > 0) {
      throw new RangeError('小件内裁剪卷清单顺序无效');
    }
    slices.push(row);
  }
  reader.done();
  return {doc, slices};
}

const VERIFIED_STATES = new Set(['ready', 'makeup']);

function stateFromVerdict(verdict: CatalogVerdict, guideState: string | undefined): string {
  switch (verdict) {
    case 'consistent': return guideState ?? 'ready';
    case 'makeup': return 'makeup';
    case 'wrong-edition': return 'wrong-edition';
    case 'corrupt': return 'damaged';
    case 'content-mismatch': return 'different-content';
    case 'missing': return guideState ?? 'no-entry';
  }
}

export interface OpenedSmallParcel {
  report: SmallParcelReport;
  guide: Guide;
  slices: Parcel[];
  doc: SmallDoc;
}

/** 收件端独立复核：不读取整包、不访问网络，只凭小件字节复算全部结论。 */
export function openSmallParcel(value: Buffer): OpenedSmallParcel {
  if (!Buffer.isBuffer(value)) {
    throw new RangeError('小件必须是字节归档');
  }
  const {doc, slices} = parseSmallPacket(value);
  if (doc.format !== 'GSP1' || doc.version !== 1) {
    throw new RangeError('小件目录版本未知');
  }
  const edition = readEdition(doc.edition);
  if (doc.revision !== edition.revision || doc.marker !== doc.entrance?.marker) {
    throw new RangeError('小件目录的版次或入口与版面不一致');
  }
  const stop = edition.starts.find(row => row.marker === doc.marker);
  if (!stop) {
    throw new RangeError('小件申请入口在版面中不存在');
  }
  const policies = doc.policies ?? {};
  const expectedItems = [stop.main, ...stop.supporting].map(link => ({
    ...link, necessity: necessityOf(link, policies),
  }));
  if (doc.catalog?.revision !== edition.revision
      || JSON.stringify(doc.catalog.items) !== JSON.stringify(expectedItems)) {
    throw new RangeError('小件申请目录不能复算为所声明的入口清单');
  }
  const expectedMeta = [...slices].sort(compareParcels).map(slice => ({
    label: slice.label, owner: slice.owner, bytes: slice.bytes.length,
    fingerprint: fingerprint(slice.bytes),
  }));
  if (JSON.stringify(doc.slices) !== JSON.stringify(expectedMeta)) {
    throw new RangeError('小件裁剪卷清单与实际字节不符');
  }
  if (doc.groupInventory.length && doc.groupInventory.reduce((sum, row) => sum + row.bytes, 0) !== doc.groupBytes) {
    throw new RangeError('小件登记的整包字节数与清单不符');
  }

  // 以裁剪卷重建导览，复用既有摘要/归属/类目核对。
  const guide = buildGuide(edition, slices);
  const routeStop = byMarker(guide, doc.marker)!;
  const guideResources = new Map(
    [routeStop.main, ...routeStop.support].map(resource => [linkKey(resource), resource]),
  );

  // 从裁剪卷自身目录构造“收到的目录”，用于两份目录的归属对照。
  const observed: Catalog['items'] = [];
  const observedMeta = new Map<string, {digest: string; state: string; length: number | null}>();
  const embeddedChapters: SmallParcelReport['scope']['embeddedChapters'] = [];
  for (const slice of slices) {
    const opened = scanVolume(slice.bytes);
    for (const entry of opened.entries) {
      const digest = entry.state === 'ready' ? fingerprint(entry.bytes) : '';
      observed.push({
        volume: slice.label,
        owner: slice.owner,
        key: entry.key,
        kind: entry.kind,
        digest,
        state: entry.state,
        revision: opened.revision,
      });
      observedMeta.set(linkKey({volume: slice.label, key: entry.key}), {
        digest, state: entry.state, length: entry.state === 'ready' ? entry.bytes.length : null,
      });
      if (entry.kind === 'chapter') {
        embeddedChapters.push({
          volume: slice.label, key: entry.key, digest, state: entry.state,
        });
      }
    }
  }
  const ownerOf = new Map(edition.volumes.map(row => [row.label, row.owner]));
  const expectedCatalog: Catalog = {
    revision: edition.revision,
    label: doc.marker,
    items: expectedItems.map(link => {
      const owner = ownerOf.get(link.volume);
      return {
        volume: link.volume,
        ...(owner ? {owner} : {}),
        key: link.key,
        kind: link.kind,
        digest: link.digest,
        revision: edition.revision,
      };
    }),
  };
  const catalog = reconcileCatalogs(expectedCatalog, {revision: edition.revision, items: observed});

  const resources: SmallResourceReport[] = expectedItems.map((link, index) => {
    const row = catalog.rows[index]!;
    const guideResource = guideResources.get(linkKey(link));
    const meta = observedMeta.get(linkKey(link));
    const state = stateFromVerdict(row.verdict, guideResource?.state);
    const verified = VERIFIED_STATES.has(state);
    return {
      volume: link.volume, key: link.key, kind: link.kind, digest: link.digest,
      necessity: link.necessity, verdict: row.verdict, state, verified,
      actualDigest: guideResource?.fingerprint ?? meta?.digest ?? null,
      length: guideResource?.length ?? meta?.length ?? null,
    };
  });

  const main = resources[0]!;
  const support = resources.slice(1);
  const mainReady = main.verified && main.kind === 'chapter';
  const requiredBlockers = support.filter(row => row.necessity === 'required' && !row.verified)
    .map(row => ({volume: row.volume, key: row.key, kind: row.kind, state: row.state, verdict: row.verdict}));
  const referenceGaps = support.filter(row => row.necessity === 'reference' && !row.verified)
    .map(row => ({volume: row.volume, key: row.key, kind: row.kind, state: row.state}));
  const access: SmallAccess = !mainReady
    ? 'blocked'
    : requiredBlockers.length
      ? 'record-only'
      : referenceGaps.length
        ? 'text-open'
        : 'complete';

  // 范围硬约束：小件中不允许出现未选入口的正文（按内容摘要判定）。
  const selectedDigest = stop.main.digest;
  const leaks: string[] = [];
  for (const chapter of embeddedChapters) {
    if (chapter.state === 'ready' && chapter.digest !== selectedDigest) {
      leaks.push(chapter.volume + '/' + chapter.key);
    }
  }
  const otherMainDigests = new Set(
    edition.starts.filter(row => row.marker !== doc.marker).map(row => row.main.digest),
  );
  for (const chapter of embeddedChapters) {
    if (chapter.state === 'ready' && otherMainDigests.has(chapter.digest) && chapter.digest !== selectedDigest) {
      if (!leaks.includes(chapter.volume + '/' + chapter.key)) {
        leaks.push(chapter.volume + '/' + chapter.key);
      }
    }
  }
  if (leaks.length) {
    throw new RangeError('小件夹带了未选入口的正文：' + leaks.join(', '));
  }

  const bytes = value.length;
  const groupBytes = doc.groupBytes;
  const ratio = groupBytes > 0 ? bytes / groupBytes : null;
  const readingRecord: ReadingRecordDraft | null = mainReady ? {
    kind: 'reading-record',
    version: 1,
    packet: fingerprint(value),
    group: doc.group,
    revision: doc.revision,
    marker: doc.marker,
    chapter: {volume: stop.main.volume, key: stop.main.key, digest: stop.main.digest},
    access,
    limitations: [
      ...requiredBlockers.map(row => '导览必需资料缺失或不可核验：' + row.volume + '/' + row.key + '（' + row.verdict + '）'),
      ...referenceGaps.map(row => '仅供参考图注未随件：' + row.volume + '/' + row.key),
    ],
  } : null;

  const report: SmallParcelReport = {
    format: 'GSP1',
    id: fingerprint(value),
    group: doc.group,
    revision: doc.revision,
    marker: doc.marker,
    pages: doc.pages,
    bytes,
    declaredGroupBytes: groupBytes,
    ratio,
    savedRatio: ratio === null ? null : 1 - ratio,
    withinThreeQuarters: groupBytes > 0 && bytes * 4 <= groupBytes,
    access,
    canReadText: mainReady,
    canGuide: mainReady && requiredBlockers.length === 0,
    resources,
    referenceGaps,
    requiredBlockers,
    catalog,
    scope: {selectedMain: {volume: stop.main.volume, key: stop.main.key, digest: stop.main.digest},
      embeddedChapters, leaks},
    issues: guide.outcome.inventory.issues,
    slices: doc.slices,
    groupInventory: doc.groupInventory,
    omitted: doc.omitted,
    readingRecord,
  };
  return {report, guide, slices, doc};
}

export function verifySmallParcel(value: Buffer): SmallParcelReport {
  return openSmallParcel(value).report;
}

/** 凭小件阅读可辨认的正文与已核验图注（不依赖整包或网络）。 */
export function readSmallText(value: Buffer) {
  const opened = openSmallParcel(value);
  const text = visibleText(opened.guide, opened.doc.marker);
  return {packet: opened.report.id, access: opened.report.access, ...text};
}

/** 导出小件内已核验的媒体条目。 */
export function readSmallMedia(value: Buffer, volume: string, key: number): Buffer {
  const opened = openSmallParcel(value);
  return extractMedia(opened.guide, opened.doc.marker, volume, key);
}

/** 在 record-only 等情形下，由收件端就已开放的正文出具本地阅读记录。 */
export function recordReading(report: SmallParcelReport, observer: string, recordedAt?: number): ReadingRecord {
  labelOf(observer);
  if (!report.readingRecord) {
    throw new RangeError('入口正文不可读，不能登记阅读');
  }
  if (recordedAt !== undefined
      && (!Number.isInteger(recordedAt) || recordedAt < 0 || recordedAt > Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('阅读记录时间无效');
  }
  const record = {
    ...report.readingRecord,
    observer,
    ...(recordedAt !== undefined ? {recordedAt} : {}),
  };
  return {...record, id: fingerprint(JSON.stringify(record))};
}
