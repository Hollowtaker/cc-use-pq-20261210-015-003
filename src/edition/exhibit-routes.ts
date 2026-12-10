import { fingerprint,labelOf } from './manifest.js';
import { byMarker,type Guide } from '../reader/navigation.js';

export interface RouteStop {
  marker:string;
  label:string;
  duration:number;
  mandatory:boolean;
  requiresMedia:boolean;
}

export interface Tour {
  name:string;
  revision:number;
  period:number;
  stops:RouteStop[];
}

interface Scheduled {
  order:number;
  marker:string;
  label:string;
  from:number;
  until:number;
  mode:'chapter'|'multimedia';
}

interface Omission {
  order:number;
  marker:string;
  reason:'not-listed'|'chapter-unavailable'|'media-unavailable'|'session-budget';
  blocks:boolean;
}

function validMinutes(n:number, label:string) {
  if (!Number.isInteger(n) || n<1 || n>360) {
    throw new RangeError(label+'应为 1 到 360 分钟');
  }
  return n;
}

export function readTour(value:Tour):Tour {
  const {name,revision,period,stops}=value;
  labelOf(name);
  validMinutes(period,'导览场次');
  if (!Number.isInteger(revision) || revision<1 || revision>65535
      || !Array.isArray(stops) || !stops.length || stops.length>32) {
    throw new RangeError('导览场次需要一个版号和明确的站点');
  }
  const visited=new Set<string>();
  const order=[];
  for (const item of stops) {
    const {marker,label,duration,mandatory,requiresMedia}=item;
    labelOf(marker);
    validMinutes(duration,'站点占用时间');
    if (visited.has(marker) || typeof label!=='string' || !label.trim() || label.length>100
        || typeof mandatory!=='boolean' || typeof requiresMedia!=='boolean') {
      throw new RangeError('导览站点无效或登记重复');
    }
    order.push({marker,label:label.trim(),duration,mandatory,requiresMedia});
    visited.add(marker);
  }
  return {name,revision,period,stops:order};
}

export function planTour(guide:Guide, input:Tour) {
  const tour=readTour(input);
  if (tour.revision!==guide.outcome.edition.revision) {
    throw new RangeError('导览场次与印刷版号不同');
  }
  const selected:Scheduled[]=[];
  const omitted:Omission[]=[];
  const requiredMinutes=tour.stops.filter(s=>s.mandatory).reduce((total,s)=>total+s.duration,0);
  let spare=tour.period-requiredMinutes;
  let used=0;
  for (const [position,stop] of tour.stops.entries()) {
    const route=byMarker(guide,stop.marker);
    const media=Boolean(route?.support.some(x=>x.kind==='media' && x.state==='ready'));
    const reason=!route?'not-listed':route.main.state!=='ready'?'chapter-unavailable':
      stop.requiresMedia&&!media?'media-unavailable':
      stop.mandatory?used+stop.duration>tour.period?'session-budget':null:stop.duration>spare?'session-budget':null;
    if (reason) {
      omitted.push({order:position+1,marker:stop.marker,reason,blocks:stop.mandatory});
      continue;
    }
    if (!stop.mandatory) {
      spare-=stop.duration;
    }
    selected.push({order:position+1,marker:stop.marker,label:stop.label,from:used,until:used+stop.duration,
      mode:media?'multimedia':'chapter'});
    used+=stop.duration;
  }
  const record={tour,source:guide.id,approved:!omitted.some(x=>x.blocks),selected,omitted,
    used,remaining:tour.period-used};
  return {...record,id:fingerprint(JSON.stringify(record))};
}

export function whereAt(plan:ReturnType<typeof planTour>, minute:number) {
  if (!Number.isInteger(minute) || minute<0 || minute>=plan.tour.period) {
    throw new RangeError('查找时间超出本场导览');
  }
  return plan.selected.find(row=>row.from<=minute && row.until>minute)??null;
}
