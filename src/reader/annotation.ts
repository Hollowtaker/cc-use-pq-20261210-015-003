import { fingerprint,labelOf } from '../edition/manifest.js';
import { byMarker,type Guide } from './navigation.js';

export interface Note {
  id:string;
  marker:string;
  editor:string;
  revision:number;
  chapter:string;
  mime:'caption'|'gloss';
  text:Buffer;
}

interface Issue {
  id:string;
  marker:string;
  reason:'wrong-edition'|'wrong-chapter'|'missing-main'|'bad-text'|'ambiguous-note';
}

const MAX_NOTES=160;
const MAX_PAYLOAD=128*1024;

function noteShape(note:Note) {
  labelOf(note.id);
  labelOf(note.marker);
  labelOf(note.editor);
  if (!Number.isInteger(note.revision) || note.revision<1 || note.revision>65535
      || typeof note.chapter!=='string' || !/^[a-f0-9]{64}$/.test(note.chapter)
      || !['caption','gloss'].includes(note.mime) || !Buffer.isBuffer(note.text)
      || !note.text.length || note.text.length>8192) {
    throw new RangeError('讲解台注释凭条无效');
  }
  return note;
}

function readText(note:Note) {
  const content=new TextDecoder('utf-8',{fatal:true}).decode(note.text).trim();
  if (!content || content.includes('\u0000') || content.split('\n').length>32) {
    throw new RangeError('讲解文字不是可读的短注释');
  }
  return content;
}

function idOf(note:Note) {
  return [note.chapter,note.revision,note.editor,note.marker,note.mime,fingerprint(note.text)].join('/');
}

export function checkAnnotations(guide:Guide, input:Note[]) {
  if (!Array.isArray(input) || input.length>MAX_NOTES) {
    throw new RangeError('注释条数超出限制');
  }
  const revision=guide.outcome.edition.revision;
  const indexed=new Map<string,Map<string,Note>>();
  let remaining=MAX_PAYLOAD;
  let duplicates=0;
  for (const entry of input) {
    const note=noteShape(entry);
    remaining-=note.text.length;
    if (remaining<0) {
      throw new RangeError('注释总体积超出限制');
    }
    const group=indexed.get(note.id)??new Map<string,Note>();
    const key=idOf(note);
    if (group.has(key)) {
      duplicates++;
    }
    group.set(key,note);
    indexed.set(note.id,group);
  }
  const accepted=[];
  const issues:Issue[]=[];
  for (const [id,group] of indexed) {
    if (group.size>1) {
      for (const marker of new Set([...group.values()].map(x=>x.marker))) {
        issues.push({id,marker,reason:'ambiguous-note'});
      }
      continue;
    }
    const note=group.values().next().value!;
    const stop=byMarker(guide,note.marker);
    if (note.revision!==revision) {
      issues.push({id,marker:note.marker,reason:'wrong-edition'});
    } else if (!stop || stop.main.state!=='ready') {
      issues.push({id,marker:note.marker,reason:'missing-main'});
    } else if (stop.main.fingerprint!==note.chapter) {
      issues.push({id,marker:note.marker,reason:'wrong-chapter'});
    } else {
      try {
        accepted.push({id,marker:note.marker,editor:note.editor,mime:note.mime,content:readText(note),
          source:fingerprint(note.text),chapter:note.chapter});
      } catch(error) {
        if (!(error instanceof TypeError || error instanceof RangeError)) {
          throw error;
        }
        issues.push({id,marker:note.marker,reason:'bad-text'});
      }
    }
  }
  issues.sort((a,b)=>a.marker.localeCompare(b.marker,'en')||a.id.localeCompare(b.id,'en'));
  accepted.sort((a,b)=>a.marker.localeCompare(b.marker,'en')||a.id.localeCompare(b.id,'en'));
  const result={revision,source:guide.id,duplicates,accepted,issues};
  return {...result,id:fingerprint(JSON.stringify(result))};
}
