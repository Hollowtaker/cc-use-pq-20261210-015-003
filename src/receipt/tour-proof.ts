import { fingerprint } from '../edition/manifest.js';
import { planTour,type Tour } from '../edition/exhibit-routes.js';
import { reviewVisit,type VisitEvent } from '../reader/visit-journal.js';
import { verifyProof,MAX_PROOF } from './guide-proof.js';

const TOKEN=Buffer.from('GTV1');
const HASH=32;
const HEADER=12;
const MAX_META=110_000;
export const TOUR_CAP=MAX_PROOF+MAX_META+HEADER+HASH;

interface Description {
  tour:Tour;
  observer:string;
  events:VisitEvent[];
}

export function freezeTour(base:Buffer, description:Description) {
  const opened=verifyProof(base);
  const available=new Set(opened.claims.map(x=>x.marker));
  const plan=planTour(opened.guide,description.tour);
  if (plan.selected.some(row=>!available.has(row.marker))) {
    throw new RangeError('导览站点没有基础凭据的入口授权');
  }
  const result=reviewVisit(plan,description.observer,description.events);
  if (!result.completed) {
    throw new RangeError('场次未完成，不能出具到访证明');
  }
  const doc=Buffer.from(JSON.stringify({guide:opened.id,plan:plan.id,visit:result.id,
    tour:plan.tour,observer:result.observer,events:result.events.map(row=>row.event)}));
  if (doc.length>MAX_META) {
    throw new RangeError('场次观测资料超出存档预算');
  }
  const head=Buffer.alloc(HEADER);
  TOKEN.copy(head);
  head.writeUInt32BE(doc.length,4);
  head.writeUInt32BE(base.length,8);
  const content=Buffer.concat([head,doc,base]);
  return Buffer.concat([content,Buffer.from(fingerprint(content),'hex')]);
}

export function reopenTour(raw:Buffer) {
  if (raw.length<=HEADER+HASH || raw.length>TOUR_CAP || !raw.subarray(0,4).equals(TOKEN)) {
    throw new RangeError('到访证明格式或长度不符合要求');
  }
  const metaSize=raw.readUInt32BE(4);
  const proofSize=raw.readUInt32BE(8);
  if (metaSize>MAX_META || !proofSize || proofSize>MAX_PROOF || HEADER+metaSize+proofSize+HASH!==raw.length) {
    throw new RangeError('到访证明两部分的字节边界无效');
  }
  if (fingerprint(raw.subarray(0,-HASH))!==raw.subarray(-HASH).toString('hex')) {
    throw new RangeError('到访证明的整体摘要不符');
  }
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(HEADER,HEADER+metaSize)));
  const proof=verifyProof(raw.subarray(HEADER+metaSize,-HASH));
  const plan=planTour(proof.guide,doc.tour);
  const known=new Set(proof.claims.map(x=>x.marker));
  const visit=reviewVisit(plan,doc.observer,doc.events);
  if (plan.selected.some(x=>!known.has(x.marker)) || !visit.completed
      || proof.id!==doc.guide || plan.id!==doc.plan || visit.id!==doc.visit) {
    throw new RangeError('到访凭据未能复算为所声称的结论');
  }
  return {fingerprint:fingerprint(raw),plan,visit};
}
