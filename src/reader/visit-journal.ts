import { fingerprint,labelOf } from '../edition/manifest.js';
import { whereAt,type planTour } from '../edition/exhibit-routes.js';

type Plan = ReturnType<typeof planTour>;

export interface VisitEvent {
  index:number;
  observer:string;
  at:number;
  marker:string;
  action:'arrival'|'read'|'play';
}

interface Finding {
  index:number;
  reason:'unknown-observer'|'outside-stop'|'no-arrival'|'no-media'|'repeat'|'before-booking';
}

export interface Visit {
  event:VisitEvent;
  status:'confirmed'|'ignored';
}

function checkEvent(raw:VisitEvent, period:number, lastIndex:number, lastTime:number):VisitEvent {
  const {index,observer,at,marker,action}=raw;
  labelOf(observer);
  labelOf(marker);
  if (!Number.isInteger(index) || index<=lastIndex || index>8192
      || !Number.isInteger(at) || at<lastTime || at<0 || at>=period
      || !['arrival','read','play'].includes(action)) {
    throw new RangeError('到访记录不符合场次顺序');
  }
  return {index,observer,at,marker,action};
}

export function reviewVisit(plan:Plan, observer:string, log:VisitEvent[]) {
  labelOf(observer);
  if (!Array.isArray(log) || log.length>300) {
    throw new RangeError('场次到访记录超过上限');
  }
  const result: Visit[]=[];
  const findings:Finding[]=[];
  const seen=new Map<string,Set<VisitEvent['action']>>();
  let previousIndex=0;
  let previousTime=0;
  for (const raw of log) {
    const event=checkEvent(raw,plan.tour.period,previousIndex,previousTime);
    previousIndex=event.index;
    previousTime=event.at;
    const actual=whereAt(plan,event.at);
    const actions=seen.get(event.marker)??new Set();
    let reason:Finding['reason']|undefined;
    if (event.observer!==observer) {
      reason='unknown-observer';
    } else if (!actual || actual.marker!==event.marker) {
      const planned=plan.selected.find(x=>x.marker===event.marker);
      reason=planned && event.at<planned.from?'before-booking':'outside-stop';
    } else if (event.action!=='arrival' && !actions.has('arrival')) {
      reason='no-arrival';
    } else if (event.action==='play' && actual.mode!=='multimedia') {
      reason='no-media';
    } else if (actions.has(event.action)) {
      reason='repeat';
    }
    if (reason) {
      findings.push({index:event.index,reason});
      result.push({event,status:'ignored'});
    } else {
      actions.add(event.action);
      seen.set(event.marker,actions);
      result.push({event,status:'confirmed'});
    }
  }
  const unconfirmed=plan.selected.flatMap(row=>{
    const events=seen.get(row.marker)??new Set();
    const mustPlay=plan.tour.stops[row.order-1]?.requiresMedia;
    const missing=(['arrival','read',...(mustPlay?['play']:[])] as VisitEvent['action'][]).filter(x=>!events.has(x));
    return missing.length?[{marker:row.marker,missing}]:[];
  });
  const report={observer,plan:plan.id,completed:plan.approved && unconfirmed.length===0 && findings.length===0,
    events:result,findings,unconfirmed};
  return {...report,id:fingerprint(JSON.stringify(report))};
}
