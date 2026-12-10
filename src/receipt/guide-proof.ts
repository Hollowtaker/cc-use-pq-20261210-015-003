import type { Parcel } from '../catalog/stock.js';
import { MAX_SHIPMENTS, MAX_BYTES } from '../catalog/stock.js';
import { buildGuide, byMarker, type Guide } from '../reader/navigation.js';
import { fingerprint, labelOf, type Edition } from '../edition/manifest.js';

const MARK = Buffer.from('GPR1');
const SHA = 32;
const MAX_REGISTRY = 320_000;
export const MAX_PROOF = MAX_BYTES + MAX_REGISTRY + MAX_SHIPMENTS*128 + 128;

class Slice {
  private at = 0;
  constructor(private readonly value: Buffer) {}

  cut(size: number) {
    if (!Number.isInteger(size) || size<0 || size>this.value.length-this.at) {
      throw new RangeError('凭据在字节位置 '+this.at+' 截断');
    }
    const bytes = this.value.subarray(this.at,this.at+size);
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
    if (size<1 || size>32) {
      throw new RangeError('归档中的卷名尺寸无效');
    }
    return labelOf(new TextDecoder('utf-8',{fatal:true}).decode(this.cut(size)));
  }

  done() {
    if (this.at!==this.value.length) {
      throw new RangeError('凭据包含未登记的额外字节');
    }
  }
}

function word(n: number) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(n);
  return size;
}

function name(value: string) {
  const bytes = Buffer.from(labelOf(value),'ascii');
  return Buffer.concat([Buffer.from([bytes.length]),bytes]);
}

const compare = (a: Parcel,b: Parcel) => a.label.localeCompare(b.label,'en') || a.owner.localeCompare(b.owner,'en')
  || Buffer.compare(a.bytes,b.bytes);

function selection(guide: Guide, markers: string[]) {
  if (!Array.isArray(markers) || !markers.length || markers.length>100 || new Set(markers).size!==markers.length) {
    throw new RangeError('导览凭据入口选择无效');
  }
  return [...markers].sort().map(marker=>{
    const stop = byMarker(guide,marker);
    if (!stop || stop.main.state!=='ready') {
      throw new RangeError('入口没有可核验的章节：'+marker);
    }
    return {marker,status:stop.status};
  });
}

export function issueProof(edition: Edition, parcels: Parcel[], markers: string[]) {
  const guide = buildGuide(edition,parcels);
  const claims = selection(guide,markers);
  const doc = Buffer.from(JSON.stringify({edition:guide.outcome.edition,claims,id:guide.id}));
  if (doc.length>MAX_REGISTRY) {
    throw new RangeError('版面资料过大');
  }
  const input = [...parcels].sort(compare);
  const chunks = [MARK,word(doc.length),doc,Buffer.from([input.length])];
  for (const item of input) {
    chunks.push(name(item.label),name(item.owner),word(item.bytes.length),
      Buffer.from(fingerprint(item.bytes),'hex'),item.bytes);
  }
  const body = Buffer.concat(chunks);
  if (body.length+SHA>MAX_PROOF) {
    throw new RangeError('导览凭据超出传递限制');
  }
  return Buffer.concat([body,Buffer.from(fingerprint(body),'hex')]);
}

export function verifyProof(value: Buffer) {
  if (value.length<MARK.length+SHA || value.length>MAX_PROOF) {
    throw new RangeError('导览凭据长度无效');
  }
  const body = value.subarray(0,-SHA);
  if (fingerprint(body)!==value.subarray(-SHA).toString('hex')) {
    throw new RangeError('导览凭据整体摘要不符');
  }
  const reader = new Slice(body);
  if (!reader.cut(MARK.length).equals(MARK)) {
    throw new RangeError('导览凭据版本未知');
  }
  const length = reader.word();
  if (length>MAX_REGISTRY) {
    throw new RangeError('存档版面超出限制');
  }
  const doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(reader.cut(length)));
  const count = reader.octet();
  if (count<1 || count>MAX_SHIPMENTS) {
    throw new RangeError('凭据内原件数量无效');
  }
  const parcels: Parcel[] = [];
  let remaining = MAX_BYTES;
  for (let i=0;i<count;i++) {
    const label = reader.name();
    const owner = reader.name();
    const size = reader.word();
    if (size>remaining) {
      throw new RangeError('凭据内原件字节数超限');
    }
    remaining -= size;
    const digest = reader.cut(SHA);
    const bytes = Buffer.from(reader.cut(size));
    if (fingerprint(bytes)!==digest.toString('hex')) {
      throw new RangeError('归档卷册的原字节摘要不符');
    }
    const row = {label,owner,bytes};
    if (parcels.length && compare(parcels.at(-1)!,row)>0) {
      throw new RangeError('导览凭据卷册清单顺序无效');
    }
    parcels.push(row);
  }
  reader.done();
  const guide = buildGuide(doc.edition,parcels);
  const claims = selection(guide,doc.claims.map((row:{marker:string})=>row.marker));
  if (guide.id!==doc.id || JSON.stringify(claims)!==JSON.stringify(doc.claims)) {
    throw new RangeError('实物卷册不能复算出归档里的导览结果');
  }
  return {id:fingerprint(value),claims,guide};
}
