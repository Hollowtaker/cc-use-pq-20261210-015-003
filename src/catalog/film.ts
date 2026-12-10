import { createHash } from 'node:crypto';

const MAGIC=Buffer.from('VID1');
const HEADER=10;
const DIGEST=32;
const ENTRY=42;
const MAX_FRAMES=90;
const MAX_FILM=64*1024;
const MAX_DURATION=8*60*1000;

export interface Frame {
  starts:number;
  ends:number;
  bytes:Buffer;
}

function hash(bytes:Buffer) {
  return createHash('sha256').update(bytes).digest();
}

function timing(starts:number,ends:number,previous:number) {
  if (!Number.isInteger(starts) || !Number.isInteger(ends) || starts<previous || starts>=ends || ends>MAX_DURATION) {
    throw new RangeError('影像区段时间不合规');
  }
}

export function packFilm(chunks:Frame[]) {
  if (!Array.isArray(chunks) || !chunks.length || chunks.length>MAX_FRAMES) {
    throw new RangeError('影像区段数量超出范围');
  }
  const directory=Buffer.alloc(HEADER+chunks.length*ENTRY);
  MAGIC.copy(directory);
  directory.writeUInt16BE(chunks.length,4);
  const content=[];
  let offset=0;
  let previous=0;
  for (const [index,chunk] of chunks.entries()) {
    timing(chunk.starts,chunk.ends,previous);
    if (!Buffer.isBuffer(chunk.bytes) || !chunk.bytes.length || chunk.bytes.length>65535) {
      throw new RangeError('影像区段需要有效的合成数据');
    }
    const at=HEADER+index*ENTRY;
    directory.writeUInt32BE(chunk.starts,at);
    directory.writeUInt32BE(chunk.ends,at+4);
    directory.writeUInt16BE(chunk.bytes.length,at+8);
    hash(chunk.bytes).copy(directory,at+10);
    previous=chunk.ends;
    offset+=chunk.bytes.length;
    content.push(chunk.bytes);
  }
  if (directory.length+DIGEST+offset>MAX_FILM) {
    throw new RangeError('影像总字节数超出限制');
  }
  directory.writeUInt32BE(offset,6);
  return Buffer.concat([directory,hash(directory),...content]);
}

interface Section {
  starts:number;
  ends:number;
  bytes:Buffer|null;
  offset:number;
  size:number;
  state:'ready'|'damaged'|'truncated';
}

export function scanFilm(raw:Buffer) {
  if (raw.length<HEADER+DIGEST || raw.length>MAX_FILM || !raw.subarray(0,4).equals(MAGIC)) {
    throw new RangeError('影像文件头无效');
  }
  const count=raw.readUInt16BE(4);
  const payload=raw.readUInt32BE(6);
  if (!count || count>MAX_FRAMES || payload>MAX_FILM) {
    throw new RangeError('影像目录数量或体积不合规');
  }
  const end=HEADER+count*ENTRY;
  const beginning=end+DIGEST;
  if (raw.length<beginning || beginning+payload>MAX_FILM
      || !raw.subarray(end,beginning).equals(hash(raw.subarray(0,end)))) {
    throw new RangeError('影像区段目录不完整');
  }
  if (raw.length>beginning+payload) {
    throw new RangeError('影像尾部有未登记内容');
  }
  const frames:Section[]=[];
  let cursor=beginning;
  let previous=0;
  for (let pos=HEADER;pos<end;pos+=ENTRY) {
    const starts=raw.readUInt32BE(pos);
    const ends=raw.readUInt32BE(pos+4);
    timing(starts,ends,previous);
    const size=raw.readUInt16BE(pos+8);
    if (!size || cursor+size>beginning+payload) {
      throw new RangeError('影像区段的目录位置越界');
    }
    const bytes=raw.subarray(cursor,cursor+size);
    const state:Section['state']=bytes.length!==size?'truncated':
      hash(bytes).equals(raw.subarray(pos+10,pos+ENTRY))?'ready':'damaged';
    frames.push({starts,ends,offset:cursor,size,state,bytes:state==='ready'?Buffer.from(bytes):null});
    cursor+=size;
    previous=ends;
  }
  if (cursor!==beginning+payload) {
    throw new RangeError('影像目录未覆盖所声明的全部字节');
  }
  return {frames,duration:previous,truncated:raw.length!==cursor};
}

export function filmWindow(raw:Buffer, from:number, until:number) {
  if (!Number.isInteger(from) || !Number.isInteger(until) || from<0 || from>=until || until>MAX_DURATION) {
    throw new RangeError('回查影像时间范围不合规');
  }
  const decoded=scanFilm(raw);
  const locations=[];
  let next=from;
  let verified=0;
  for (const f of decoded.frames) {
    if (f.starts>=until) {
      break;
    }
    if (f.ends<=next) {
      continue;
    }
    const start=Math.max(next,f.starts);
    if (start>next) {
      locations.push({from:next,until:start,state:'no-segment' as const,offset:null,bytes:null});
    }
    const end=Math.min(until,f.ends);
    locations.push({from:start,until:end,state:f.state,offset:f.offset,bytes:f.size});
    if (f.state==='ready') {
      verified+=end-start;
    }
    next=end;
  }
  if (next<until) {
    locations.push({from:next,until,state:'no-segment' as const,offset:null,bytes:null});
  }
  return {from,until,verified,complete:verified===until-from,locations};
}
