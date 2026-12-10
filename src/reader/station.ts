import { labelOf } from '../edition/manifest.js';
import type { Guide } from './navigation.js';
import { inspectPages,repairList } from './reader-desk.js';

interface Assignment {
  station:string;
  firstPage:number;
  lastPage:number;
}

export function stationSheet(guide:Guide, assignment:Assignment) {
  const name=labelOf(assignment.station);
  const intervals=inspectPages(guide,assignment.firstPage,assignment.lastPage);
  const work=new Set(intervals.flatMap(row=>row.marker?[row.marker]:[]));
  const unreadable=intervals.filter(row=>row.status==='unavailable');
  const mediaMissing=intervals.filter(row=>row.status==='chapter-only');
  const unlisted=intervals.filter(row=>row.status==='no-print-marker');
  const available=intervals.filter(row=>row.status==='ready');
  const selected=[];
  for (const stop of guide.outcome.route) {
    if (!work.has(stop.marker)) {
      continue;
    }
    const requirements=[stop.main,...stop.support].map(x=>({
      volume:x.volume,key:x.key,kind:x.kind,state:x.state,offset:x.offset,
    }));
    selected.push({marker:stop.marker,status:stop.status,requirements});
  }
  const limits={from:assignment.firstPage,through:assignment.lastPage};
  const defects=repairList(guide).flatMap(need=>{
    const readers=need.readers.filter(marker=>work.has(marker));
    return readers.length?[{...need,readers}]:[];
  });
  return {station:name,revision:guide.outcome.edition.revision,guide:guide.id,limits,
    selected,available,unreadable,mediaMissing,unlisted,defects};
}
