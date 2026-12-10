import { byMarker, byPage, type Guide } from './navigation.js';
import { fingerprint } from '../edition/manifest.js';

type Stop = NonNullable<ReturnType<typeof byPage>>;

export interface DeskLookup {
  marker?: string;
  page?: number;
  revision: number;
}

export function checkTicket(guide: Guide, request: DeskLookup) {
  if (!Number.isInteger(request.revision) || request.revision<1 || request.revision>65535) {
    throw new RangeError('查阅凭条没有有效版号');
  }
  const atPage = request.page!==undefined;
  const atMarker = request.marker!==undefined;
  if (atPage===atMarker) {
    throw new RangeError('凭条应填写页码或印刷入口之一');
  }
  if (request.revision!==guide.outcome.edition.revision) {
    return {verdict:'wrong-edition',revision:request.revision,found:null};
  }
  const found = atPage?byPage(guide,request.page!):byMarker(guide,request.marker!);
  return {verdict:found?.status??'unlisted',revision:request.revision,found};
}

function stateOf(reason: string) {
  switch (reason) {
    case 'no-volume': return '卷册尚不可用';
    case 'no-entry': return '卷内没有此条目';
    case 'damaged': return '内容摘要不符';
    case 'kind-mismatch': return '条目类型不一致';
    case 'different-content': return '当前条目与本版预期内容不同';
    default: return reason;
  }
}

export function repairList(guide: Guide) {
  const requirements = new Map<string,{
    volume:string; key:number; kind:string; issue:string; readers: Set<string>;
  }>();
  for (const stop of guide.outcome.route) {
    for (const resource of [stop.main,...stop.support]) {
      if (resource.state==='ready') {
        continue;
      }
      const key = [resource.volume,resource.key,resource.kind,resource.state].join('/');
      const prior = requirements.get(key) ?? {volume:resource.volume,key:resource.key,
        kind:resource.kind,issue:stateOf(resource.state),readers:new Set<string>()};
      prior.readers.add(stop.marker);
      requirements.set(key,prior);
    }
  }
  return [...requirements.values()].sort((a,b)=>a.volume.localeCompare(b.volume,'en') || a.key-b.key)
    .map(item=>({...item,readers:[...item.readers].sort()}));
}

function linesOf(text: string) {
  const rows = text.split('\n');
  if (rows.length>400 || rows.some(r=>r.length>1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(r))) {
    throw new RangeError('条目文本中包含不适合阅读的内容');
  }
  return rows;
}

export function visibleText(guide: Guide, marker:string) {
  const stop = byMarker(guide,marker);
  if (!stop || stop.main.state!=='ready') {
    throw new RangeError('纸本入口没有可读章节');
  }
  const reader = new TextDecoder('utf-8',{fatal:true});
  const decoded = [stop.main,...stop.support.filter(x=>x.kind==='caption' && x.state==='ready')].map(resource=>{
    const row = guide.stock.kept.get(resource.volume)?.entries.get(resource.key);
    if (row?.state!=='ready' || fingerprint(row.bytes)!==resource.fingerprint) {
      throw new RangeError('条目原件与验收结果不一致');
    }
    return {kind:resource.kind,volume:resource.volume,key:resource.key,lines:linesOf(reader.decode(row.bytes))};
  });
  return {marker,revision:guide.outcome.edition.revision,decoded,unavailable:stop.support.filter(x=>x.state!=='ready')};
}

interface Interval {
  from: number;
  through: number;
  status: Stop['status'] | 'no-print-marker';
  marker: string | null;
}

export function inspectPages(guide: Guide, from:number, through:number): Interval[] {
  if (!Number.isInteger(from) || !Number.isInteger(through) || from<1 || from>through || through>8192) {
    throw new RangeError('请输入有效的页码范围');
  }
  const result: Interval[]=[];
  let cursor = from;
  for (const stop of guide.outcome.route) {
    if (stop.from>through) {
      break;
    }
    if (stop.through<cursor) {
      continue;
    }
    const first = Math.max(cursor,stop.from);
    if (first>cursor) {
      result.push({from:cursor,through:first-1,status:'no-print-marker',marker:null});
    }
    const last = Math.min(through,stop.through);
    result.push({from:first,through:last,status:stop.status,marker:stop.marker});
    cursor = last+1;
  }
  if (cursor<=through) {
    result.push({from:cursor,through,status:'no-print-marker',marker:null});
  }
  return result;
}
