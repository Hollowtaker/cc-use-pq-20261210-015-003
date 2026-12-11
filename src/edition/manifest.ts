import { createHash } from 'node:crypto';

export interface PrintEntry {
  marker: string;
  from: number;
  through: number;
  main: Link;
  supporting: Link[];
}

export type Necessity = 'required' | 'reference';

export interface Link {
  volume: string;
  key: number;
  kind: 'chapter' | 'caption' | 'media';
  digest: string;
  /**
   * 该资料对入口交接的必要性：
   * required 为入口导览必需（缺失时只能记录阅读）；
   * reference 为本站仅供参考（缺失时仍可开放正文）。
   * 未登记时按类目取默认：正文与影像必需，图注仅供参考。
   */
  necessity?: Necessity;
}

export interface Edition {
  revision: number;
  volumes: {label: string; owner: string}[];
  starts: PrintEntry[];
}

function range(value: number, low: number, high: number, field: string) {
  if (!Number.isInteger(value) || value<low || value>high) {
    throw new RangeError('版面记录中的'+field+'无效');
  }
  return value;
}

export function labelOf(value: string){
  if (typeof value!=='string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value)) {
    throw new RangeError('印刷索引标识无效');
  }
  return value;
}

export function fingerprint(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex');
}

function checkedLink(input: Link, volumes: Set<string>): Link {
  const {volume, key, kind, digest} = input;
  if (!volumes.has(volume)) {
    throw new RangeError('版面引用了未登记的卷册');
  }
  if (!['chapter','caption','media'].includes(kind) || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new RangeError('版面引用缺少类目或有效摘要');
  }
  const link: Link = {volume, key: range(key,1,65535,'条号'), kind, digest};
  if (input.necessity!==undefined) {
    if (input.necessity!=='required' && input.necessity!=='reference') {
      throw new RangeError('版面引用的必要性标记无效');
    }
    link.necessity = input.necessity;
  }
  return link;
}

function unique<T>(items: T[], key: (item:T)=>string, problem: string) {
  if (new Set(items.map(key)).size!==items.length) {
    throw new RangeError(problem);
  }
}

export function readEdition(input: Edition): Edition {
  const {revision,volumes,starts} = input;
  range(revision,1,65535,'版号');
  if (!Array.isArray(volumes) || !volumes.length || volumes.length>32
      || !Array.isArray(starts) || !starts.length || starts.length>256) {
    throw new RangeError('版面卷册或入口数无效');
  }
  const catalog = volumes.map(row=>({label:labelOf(row.label),owner:labelOf(row.owner)}));
  catalog.sort((a,b)=>a.label.localeCompare(b.label,'en'));
  unique(catalog,x=>x.label,'版面卷册编号重复');
  const allowed = new Set(catalog.map(x=>x.label));
  const references = starts.map(raw=>{
    const marker = labelOf(raw.marker);
    const from = range(raw.from,1,8192,'起页');
    const through = range(raw.through,from,8192,'止页');
    const main = checkedLink(raw.main,allowed);
    if (main.kind!=='chapter' || !Array.isArray(raw.supporting) || raw.supporting.length>24) {
      throw new RangeError('印刷入口需要一份主章节及其资料清单');
    }
    const supporting = raw.supporting.map(link=>checkedLink(link,allowed));
    if (supporting.some(link=>link.kind==='chapter')) {
      throw new RangeError('辅助链接只能是说明或媒体');
    }
    unique(supporting,x=>x.volume+'/'+x.key,'同一入口不能重复登记辅助资料');
    return {marker,from,through,main,supporting};
  });
  unique(references,x=>x.marker,'印刷入口号重复');
  references.sort((a,b)=>a.from-b.from);
  for (let i=1;i<references.length;i++) {
    if (references[i]!.from<=references[i-1]!.through) {
      throw new RangeError('同版印刷入口的页码范围相交');
    }
  }
  return {revision,volumes:catalog,starts:references};
}
