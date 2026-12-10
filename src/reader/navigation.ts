import { findVolumes, stockOverview, type Parcel, type Stock } from '../catalog/stock.js';
import { fingerprint, labelOf, readEdition, type Edition, type Link, type PrintEntry } from '../edition/manifest.js';

interface Resource {
  kind: Link['kind'];
  volume: string;
  key: number;
  state: 'ready' | 'no-volume' | 'no-entry' | 'damaged' | 'kind-mismatch' | 'different-content';
  offset: number | null;
  length: number | null;
  fingerprint: string | null;
  source: string | null;
}

function resolve(link: Link, stock: Stock): Resource {
  const row = stock.kept.get(link.volume);
  const resource: Resource = {
    kind:link.kind,volume:link.volume,key:link.key,state:'no-volume',
    offset:null,length:null,fingerprint:null,source:row?.fingerprint??null,
  };
  if (!row) {
    return resource;
  }
  const entry = row.entries.get(link.key);
  if (!entry) {
    return {...resource,state:'no-entry'};
  }
  resource.offset = entry.offset;
  if (entry.kind!==link.kind) {
    return {...resource,state:'kind-mismatch'};
  }
  if (entry.state!=='ready') {
    return {...resource,state:'damaged'};
  }
  const actual = fingerprint(entry.bytes);
  return {...resource,fingerprint:actual,length:entry.bytes.length,state:actual===link.digest?'ready':'different-content'};
}

function stops(entry: PrintEntry, stock: Stock) {
  const main = resolve(entry.main,stock);
  const support = entry.supporting.map(link=>resolve(link,stock));
  const status = main.state!=='ready'?'unavailable':support.every(row=>row.state==='ready')?'ready':'chapter-only';
  return {marker:entry.marker,from:entry.from,through:entry.through,status,main,support};
}

export type Guide = ReturnType<typeof buildGuide>;

export function buildGuide(raw: Edition, parcels: Parcel[]) {
  const edition = readEdition(raw);
  const stock = findVolumes(edition,parcels);
  const route = edition.starts.map(entry=>stops(entry,stock));
  const outcome = {edition,inventory:stockOverview(stock),route};
  return {stock,outcome,id:fingerprint(JSON.stringify(outcome))};
}

type Route = Guide['outcome']['route'][number];

export function byPage(guide: Guide, page: number): Route | null {
  if (!Number.isInteger(page) || page<1 || page>8192) {
    throw new RangeError('查阅页码无效');
  }
  const route = guide.outcome.route;
  let start = 0;
  let end = route.length;
  while (start<end) {
    const middle = (start+end) >>> 1;
    if (route[middle]!.through<page) {
      start = middle+1;
    } else {
      end = middle;
    }
  }
  const candidate = route[start];
  return candidate && candidate.from<=page?candidate:null;
}

export function byMarker(guide: Guide, marker: string): Route | null {
  labelOf(marker);
  return guide.outcome.route.find(row=>row.marker===marker) ?? null;
}

export function extractMedia(guide: Guide, marker: string, volume: string, key: number): Buffer {
  const result = byMarker(guide,marker);
  const selected = result?.support.find(x=>x.volume===volume && x.key===key && x.kind==='media');
  if (result?.main.state!=='ready' || selected?.state!=='ready') {
    throw new RangeError('当前印刷入口没有可导出的此媒体条目');
  }
  const raw = guide.stock.kept.get(volume)?.entries.get(key);
  if (raw?.state!=='ready' || fingerprint(raw.bytes)!==selected.fingerprint) {
    throw new RangeError('已核验的条目已经变化');
  }
  return Buffer.from(raw.bytes);
}

export function differences(a: Guide, b: Guide) {
  if (a.outcome.edition.revision===b.outcome.edition.revision) {
    throw new RangeError('需要两个不同印刷版');
  }
  const left = new Map(a.outcome.route.map(r=>[r.marker,r]));
  const right = new Map(b.outcome.route.map(r=>[r.marker,r]));
  const markers = [...new Set([...left.keys(),...right.keys()])].sort();
  return markers.flatMap(marker=>{
    const previous = left.get(marker);
    const next = right.get(marker);
    if (!previous || !next) {
      return [{marker,change:previous?'retired':'introduced',previous:previous??null,next:next??null}];
    }
    const compare = (r:Route) => ({
      pages:[r.from,r.through],
      main:[r.main.volume,r.main.key,r.main.state,r.main.fingerprint],
      support:r.support.map(x=>[x.kind,x.volume,x.key,x.state,x.fingerprint]),
    });
    if (JSON.stringify(compare(previous))===JSON.stringify(compare(next))) {
      return [];
    }
    return [{marker,change:'revised',previous,next}];
  });
}
