import { fingerprint } from '../edition/manifest.js';
import type { SectionKind } from '../booklet.js';

/**
 * 两份目录对照后的归属判定。
 *
 * - consistent:   同卷、同条号、同类目且内容摘要一致；
 * - makeup:       本版补交——印次一致、内容摘要一致，只是条目被归到另一卷/另一台；
 * - wrong-edition: 错版——收件目录或卷内版号与申请印次不同；
 * - corrupt:      收到的内容已损坏——条目校验摘要不符或卷内标为 damaged；
 * - content-mismatch: 同版同归属但实际内容与本版目录摘要不同；
 * - missing:      收件目录中找不到该条目。
 */
export type CatalogVerdict =
  | 'consistent'
  | 'makeup'
  | 'wrong-edition'
  | 'corrupt'
  | 'content-mismatch'
  | 'missing';

export interface CatalogItem {
  volume: string;
  owner?: string;
  key: number;
  kind: SectionKind;
  /** 条目原始内容的 sha256 十六进制摘要；损坏条目可留空。 */
  digest: string;
  state?: 'ready' | 'damaged';
  /** 该条目所在卷册自己的版号；缺省回退到目录顶层 revision。 */
  revision?: number;
}

export interface Catalog {
  revision: number;
  label?: string;
  items: CatalogItem[];
}

export interface ReconcileRow {
  expected: CatalogItem;
  observed: CatalogItem | null;
  verdict: CatalogVerdict;
  reason: string;
}

export type ReconcileClassification = CatalogVerdict | 'all-consistent' | 'mixed';

export interface ReconcileResult {
  expectedRevision: number;
  observedRevision: number | null;
  revisionMatch: boolean;
  rows: ReconcileRow[];
  extra: CatalogItem[];
  classification: ReconcileClassification;
  id: string;
}

const DIGEST = /^[a-f0-9]{64}$/;

export function parseCatalog(value: unknown): Catalog {
  if (typeof value!=='object' || value===null) {
    throw new RangeError('目录文件不是有效对象');
  }
  const raw = value as Record<string, unknown>;
  if (!Number.isInteger(raw.revision) || (raw.revision as number)<1 || (raw.revision as number)>65535) {
    throw new RangeError('目录缺少有效印次');
  }
  if (!Array.isArray(raw.items) || raw.items.length>512) {
    throw new RangeError('目录条目列表无效');
  }
  const items: CatalogItem[] = raw.items.map((row,index)=>{
    if (typeof row!=='object' || row===null) {
      throw new RangeError('目录第 '+index+' 条不是对象');
    }
    const item = row as Record<string, unknown>;
    if (typeof item.volume!=='string' || !/^[a-z][a-z0-9-]{0,31}$/.test(item.volume)
        || !Number.isInteger(item.key) || (item.key as number)<1 || (item.key as number)>65535
        || !['chapter','caption','media'].includes(item.kind as string)
        || typeof item.digest!=='string'
        || (item.digest.length>0 && !DIGEST.test(item.digest))) {
      throw new RangeError('目录第 '+index+' 条的归属、条号、类目或摘要无效');
    }
    const parsed: CatalogItem = {
      volume: item.volume as string,
      key: item.key as number,
      kind: item.kind as SectionKind,
      digest: item.digest as string,
    };
    if (typeof item.owner==='string' && item.owner) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(item.owner)) {
        throw new RangeError('目录第 '+index+' 条的值守台标识无效');
      }
      parsed.owner = item.owner;
    }
    if (item.state==='ready' || item.state==='damaged') {
      parsed.state = item.state;
    }
    if (item.revision!==undefined) {
      if (!Number.isInteger(item.revision) || (item.revision as number)<1 || (item.revision as number)>65535) {
        throw new RangeError('目录第 '+index+' 条的卷内版号无效');
      }
      parsed.revision = item.revision as number;
    }
    return parsed;
  });
  return {revision:raw.revision as number, ...(typeof raw.label==='string'?{label:raw.label}:{}), items};
}

function findObserved(expected: CatalogItem, received: CatalogItem[]) {
  const exact = received.find(item=>item.volume===expected.volume && item.key===expected.key && item.kind===expected.kind);
  if (exact) {
    return {item:exact, moved:false};
  }
  // 目录长得相似但某项归属不同：按条号与类目在其它卷里找同一条材料。
  const sameIdentity = received.filter(item=>item.key===expected.key && item.kind===expected.kind);
  const byDigest = sameIdentity.find(item=>item.digest && item.digest===expected.digest);
  const chosen = byDigest ?? sameIdentity.find(item=>item.state!=='damaged') ?? sameIdentity[0];
  return chosen ? {item:chosen, moved:true} : {item:null, moved:false};
}

function classify(expected: CatalogItem, observed: CatalogItem | null, receivedRevision: number)
    : {verdict: CatalogVerdict; reason: string} {
  if (!observed) {
    return {verdict:'missing', reason:'收件目录中没有条号 '+expected.key+' 的'+expected.kind};
  }
  const revision = observed.revision ?? receivedRevision;
  if (revision!==expected.revision) {
    return {verdict:'wrong-edition',
      reason:'申请印次为 '+expected.revision+'，收到卷册版号为 '+revision+'，属于错版'};
  }
  if (observed.state==='damaged') {
    return {verdict:'corrupt', reason:'条目内容摘要与卷内登记不符，收到的内容已损坏'};
  }
  if (expected.digest && observed.digest && observed.digest!==expected.digest) {
    return {verdict:'content-mismatch', reason:'同版条目内容摘要与本版目录不一致'};
  }
  const ownerMoved = expected.owner && observed.owner && expected.owner!==observed.owner;
  if (observed.volume!==expected.volume || ownerMoved) {
    const destination = observed.volume + (observed.owner?(' / '+observed.owner):'');
    const source = expected.volume + (expected.owner?(' / '+expected.owner):'');
    return {verdict:'makeup',
      reason:'版次与内容摘要一致，材料由 '+source+' 改归 '+destination+' 交接，属于本版补交'};
  }
  return {verdict:'consistent', reason:'归属、版次与内容摘要均一致'};
}

export function reconcileCatalogs(expectedInput: Catalog, receivedInput: Catalog): ReconcileResult {
  const expected = parseCatalog(expectedInput);
  const received = parseCatalog(receivedInput);
  const used = new Set<CatalogItem>();
  const rows: ReconcileRow[] = expected.items.map(item=>{
    const match = findObserved(item, received.items);
    if (match.item) {
      used.add(match.item);
    }
    const {verdict, reason} = classify({...item, revision:expected.revision}, match.item, received.revision);
    return {expected:{...item,revision:expected.revision}, observed:match.item?{...match.item}:null, verdict, reason};
  });
  const extra = received.items.filter(item=>!used.has(item));
  const verdicts = rows.map(row=>row.verdict).filter(v=>v!=='consistent');
  let classification: ReconcileClassification = 'all-consistent';
  if (verdicts.length) {
    const unique = new Set(verdicts);
    classification = unique.size===1 ? verdicts[0]! : 'mixed';
  }
  const body = {expectedRevision:expected.revision, observedRevision:received.revision,
    revisionMatch:expected.revision===received.revision, rows, extra, classification};
  return {...body, id:fingerprint(JSON.stringify(body))};
}
