import { fingerprint,labelOf } from '../edition/manifest.js';
import type { Guide } from './navigation.js';
import { visibleText } from './reader-desk.js';
import type { checkAnnotations } from './annotation.js';

type AnnotationPack=ReturnType<typeof checkAnnotations>;

interface Selector {
  marker:string;
  section:string;
  topic:string;
  phrase:string;
  firstPage:number;
}

interface Indexed extends Selector {
  stage:'chapter'|'caption'|'annotation';
  proof:string;
  nearby:string;
}

const MAX_SELECTION=512;
const MAX_QUERY=60;

function cleanPhrase(value:string) {
  if (typeof value!=='string' || !value.trim() || value.length>100 || value.includes('\n')) {
    throw new RangeError('主题索引查询词无效');
  }
  return value.normalize('NFKC').trim();
}

function normalized(row:Selector):Selector {
  const {marker,section,topic,phrase,firstPage}=row;
  labelOf(marker);
  labelOf(section);
  labelOf(topic);
  if (!Number.isInteger(firstPage) || firstPage<1 || firstPage>8192) {
    throw new RangeError('主题索引的印刷页码无效');
  }
  return {marker,section,topic,phrase:cleanPhrase(phrase),firstPage};
}

function compact(first:string, needle:string) {
  const clean=first.normalize('NFKC');
  const pos=clean.indexOf(needle);
  if (pos<0) {
    return null;
  }
  return clean.slice(Math.max(0,pos-20),Math.min(clean.length,pos+needle.length+20));
}

export function buildTopicIndex(guide:Guide, entries:Selector[], annotations:AnnotationPack) {
  if (annotations.source!==guide.id || !Array.isArray(entries) || entries.length>MAX_SELECTION) {
    throw new RangeError('主题索引和注释的资料版次不一致或条数超限');
  }
  const indexed:Indexed[]=[];
  const missing=[];
  const viewed=new Map<string,ReturnType<typeof visibleText>>();
  const seen=new Set<string>();
  const sources=new Map(guide.outcome.route.map(x=>[x.marker,x]));
  for (const original of entries) {
    const item=normalized(original);
    const key=[item.marker,item.section,item.topic,item.phrase,item.firstPage].join('/');
    if (seen.has(key)) {
      throw new RangeError('主题词条重复');
    }
    seen.add(key);
    const stop=sources.get(item.marker);
    if (!stop || stop.main.state!=='ready' || item.firstPage<stop.from || item.firstPage>stop.through) {
      missing.push({item,reason:'marker-unavailable'});
      continue;
    }
    if (!viewed.has(item.marker)) {
      viewed.set(item.marker,visibleText(guide,item.marker));
    }
    const pointer=viewed.get(item.marker)!;
    const candidates:{stage:Indexed['stage'];text:string;proof:string}[]=pointer.decoded.flatMap(row=>{
      const source=row.kind==='chapter'?stop.main:stop.support.find(x=>x.key===row.key && x.volume===row.volume);
      if (!source?.fingerprint || row.kind==='media' || item.section!==row.kind) {
        return [];
      }
      return row.lines.map(text=>({stage:row.kind as 'chapter'|'caption',text,proof:source.fingerprint!}));
    });
    if (item.section==='annotation') {
      for (const note of annotations.accepted.filter(x=>x.marker===item.marker)) {
        candidates.push(...note.content.split('\n').map(text=>({stage:'annotation' as const,text,proof:note.source})));
      }
    }
    const found=candidates.flatMap(row=>{
      const nearby=compact(row.text,item.phrase);
      return nearby===null?[]:[{stage:row.stage,proof:row.proof,nearby}];
    });
    if (!found[0]) {
      missing.push({item,reason:'phrase-not-found'});
    } else {
      indexed.push({...item,...found[0]});
    }
  }
  indexed.sort((a,b)=>a.firstPage-b.firstPage||a.topic.localeCompare(b.topic,'en')||a.phrase.localeCompare(b.phrase,'zh'));
  const source=annotations.id;
  const body={revision:guide.outcome.edition.revision,source,guide:guide.id,indexed,missing};
  return {...body,id:fingerprint(JSON.stringify(body))};
}

export function lookupTopic(index:ReturnType<typeof buildTopicIndex>,phrase:string, limit=12) {
  if (!Number.isInteger(limit) || limit<1 || limit>MAX_QUERY) {
    throw new RangeError('主题搜索返回条数超限');
  }
  const search=cleanPhrase(phrase);
  const rows=index.indexed.filter(entry=>entry.phrase.includes(search)||entry.nearby.includes(search));
  return {revision:index.revision,query:search,total:rows.length,entries:rows.slice(0,limit)};
}
