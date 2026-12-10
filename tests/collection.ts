import { packVolume,scanVolume } from '../src/booklet.js';
import type { Parcel } from '../src/catalog/stock.js';
import { fingerprint,type Edition,type Link } from '../src/edition/manifest.js';

const book1={key:2,kind:'chapter' as const,bytes:Buffer.from('上册：古巷')};
const label={key:15,kind:'caption' as const,bytes:Buffer.from('西巷入口\n图中可见木门')};
const book2={key:3,kind:'chapter' as const,bytes:Buffer.from('下册：旧市')};
const film={key:12,kind:'media' as const,bytes:Buffer.from([1,7,4,2,0,67,30])};

function makeLink(volume:string, entry:typeof book1|typeof label|typeof film):Link {
  return {volume,key:entry.key,kind:entry.kind,digest:fingerprint(entry.bytes)};
}

export function collection(revision=8) {
  const parcels:Parcel[] = [
    {label:'volume-a',owner:'front-desk',bytes:packVolume(revision,[book1,label])},
    {label:'volume-b',owner:'side-desk',bytes:packVolume(revision,[book2,film])},
  ];
  const edition:Edition={revision,volumes:parcels.map(({label,owner})=>({label,owner})),starts:[
    {marker:'old-lane',from:1,through:19,main:makeLink('volume-a',book1),
      supporting:[makeLink('volume-a',label),makeLink('volume-b',film)]},
    {marker:'old-market',from:22,through:39,main:makeLink('volume-b',book2),supporting:[makeLink('volume-b',film)]},
  ]};
  return {edition,parcels};
}

export function brokenFilm(input:Parcel) {
  const bytes=Buffer.from(input.bytes);
  const media=scanVolume(bytes).entries.find(x=>x.kind==='media')!;
  bytes[media.offset]^=1;
  return {...input,bytes};
}

export function differentMedia(input:Parcel,revision:number) {
  return {...input,bytes:packVolume(revision,[book2,{...film,bytes:Buffer.from([8,5,9,3])}])};
}

export function wrongMediaKind(input:Parcel,revision:number) {
  return {...input,bytes:packVolume(revision,[book2,{...film,kind:'caption',bytes:Buffer.from('所谓影像')}])};
}
