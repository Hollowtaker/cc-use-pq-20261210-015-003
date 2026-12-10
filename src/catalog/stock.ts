import { scanVolume, type GuideEntry } from '../booklet.js';
import { fingerprint, labelOf, type Edition } from '../edition/manifest.js';

export const MAX_SHIPMENTS = 40;
export const MAX_BYTES = 10 * 1024 * 1024;

export interface Parcel {
  label: string;
  owner: string;
  bytes: Buffer;
}

export interface Stocked {
  label: string;
  fingerprint: string;
  entries: Map<number, GuideEntry>;
}

export interface IncomingIssue {
  label: string;
  fingerprint: string;
  reason: 'unknown-volume' | 'wrong-owner' | 'different-edition' | 'damaged-volume'
    | 'ambiguous-volume';
  detail: string;
}

export interface Stock {
  kept: Map<string, Stocked>;
  issues: IncomingIssue[];
  repeats: number;
}

export function findVolumes(edition: Edition, parcels: Parcel[]): Stock {
  if (!Array.isArray(parcels) || !parcels.length || parcels.length > MAX_SHIPMENTS) {
    throw new RangeError('卷册来件数不符合限制');
  }
  const declared = new Map(edition.volumes.map(row=>[row.label,row.owner]));
  const byLabel = new Map<string, Map<string,Stocked>>();
  const issues: IncomingIssue[] = [];
  let bytesRemaining = MAX_BYTES;
  let repeats = 0;
  for (const parcel of parcels) {
    const label = labelOf(parcel.label);
    const owner = labelOf(parcel.owner);
    if (!Buffer.isBuffer(parcel.bytes) || parcel.bytes.length>bytesRemaining) {
      throw new RangeError('卷册来件累积字节超出限制');
    }
    bytesRemaining -= parcel.bytes.length;
    const id = fingerprint(parcel.bytes);
    const issue = (reason: IncomingIssue['reason'], detail: string) => issues.push({label,fingerprint:id,reason,detail});
    const expected = declared.get(label);
    if (!expected) {
      issue('unknown-volume','版面中没有登记本卷');
      continue;
    }
    if (expected!==owner) {
      issue('wrong-owner','送件人不是本印刷版登记的维护台');
      continue;
    }
    let opened: ReturnType<typeof scanVolume>;
    try {
      opened = scanVolume(parcel.bytes);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      issue('damaged-volume',error.message);
      continue;
    }
    if (opened.revision!==edition.revision) {
      issue('different-edition','卷内版号与印刷版不符');
      continue;
    }
    const choices = byLabel.get(label) ?? new Map<string,Stocked>();
    if (choices.has(id)) {
      repeats++;
    } else {
      choices.set(id,{label,fingerprint:id,entries:new Map(opened.entries.map(entry=>[entry.key,entry]))});
    }
    byLabel.set(label,choices);
  }
  const kept = new Map<string,Stocked>();
  for (const [label,choices] of byLabel) {
    if (choices.size===1) {
      kept.set(label,choices.values().next().value!);
    } else {
      for (const [id] of choices) {
        issues.push({label,fingerprint:id,reason:'ambiguous-volume',detail:'同一版的卷标对应不同原件'});
      }
    }
  }
  issues.sort((a,b)=>a.label.localeCompare(b.label,'en')||a.fingerprint.localeCompare(b.fingerprint,'en')
      || a.reason.localeCompare(b.reason,'en'));
  return {kept,issues,repeats};
}

export function stockOverview(stock: Stock) {
  const inventory = [...stock.kept.values()].sort((a,b)=>a.label.localeCompare(b.label,'en')).map(row=>{
    let ready = 0;
    const damaged = [];
    for (const [,entry] of row.entries) {
      if (entry.state==='ready') {
        ready++;
      } else {
        damaged.push({kind:entry.kind,key:entry.key,offset:entry.offset});
      }
    }
    return {volume:row.label,fingerprint:row.fingerprint,ready,damaged};
  });
  return {inventory,issues:stock.issues,retransmitted:stock.repeats};
}
