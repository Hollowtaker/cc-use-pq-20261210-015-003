import { pathToFileURL } from 'node:url';
import { packVolume, scanVolume } from './booklet.js';
import { filmWindow,packFilm } from './catalog/film.js';
import { planTour } from './edition/exhibit-routes.js';
import { freezeTour,reopenTour,TOUR_CAP } from './receipt/tour-proof.js';
import { buildTopicIndex,lookupTopic } from './reader/topic-index.js';
import { checkAnnotations } from './reader/annotation.js';
import { stationSheet } from './reader/station.js';
import { reviewVisit } from './reader/visit-journal.js';
import { MAX_BYTES, MAX_SHIPMENTS, type Parcel } from './catalog/stock.js';
import { issueProof, MAX_PROOF, verifyProof } from './receipt/guide-proof.js';
import { buildGuide, differences, extractMedia } from './reader/navigation.js';
import { checkTicket, inspectPages, repairList, visibleText } from './reader/reader-desk.js';
import { loadFile, loadJSON, storeFile } from './reader/local-files.js';
import {
  issueSmallParcel, verifySmallParcel, readSmallText, readSmallMedia,
  recordReading, readSmallRequest, SMALL_MARK, SMALL_CAP,
} from './dispatch/small-parcel.js';
import { reconcileCatalogs, parseCatalog } from './dispatch/reconcile.js';

const usage = [
  'make-volume SPEC_JSON OUTPUT',
  'inspect VOLUME',
  'catalog EDITION PARCELS',
  'issue EDITION PARCELS MARKERS OUTPUT',
  'verify PROOF',
  'lookup PROOF PRINT_REVISION KIND VALUE',
  'range PROOF FIRST_PAGE LAST_PAGE',
  'read PROOF MARKER',
  'media PROOF MARKER VOLUME KEY OUTPUT',
  'compare OLD_PROOF NEW_PROOF',
  'make-film SPEC_JSON OUTPUT',
  'film-range PROOF MARKER VOLUME KEY FROM_MS UNTIL_MS',
  'plan-tour PROOF TOUR',
  'visit PROOF TOUR OBSERVER EVENTS',
  'issue-tour PROOF TOUR OBSERVER EVENTS OUTPUT',
  'verify-tour TOUR_PROOF',
  'annotations PROOF NOTE_LIST',
  'index PROOF NOTE_LIST TOPIC_LIST',
  'topic PROOF NOTE_LIST TOPIC_LIST PHRASE',
  'station PROOF STATION FIRST_PAGE LAST_PAGE',
  'small-pack EDITION PARCELS REQUEST OUTPUT',
  'small-verify PACKET',
  'small-read PACKET',
  'small-media PACKET VOLUME KEY OUTPUT',
  'reading-record PACKET OBSERVER OUTPUT [AT_MS]',
  'catalog-check EXPECTED_CATALOG RECEIVED_CATALOG',
];

function expectArgs(args:string[], size:number) {
  if (args.length!==size) {
    throw new RangeError('导览命令参数个数不符');
  }
}

function number(value:string) {
  if (!/^[1-9]\d{0,6}$/.test(value)) {
    throw new RangeError('要求十进制正整数');
  }
  return Number(value);
}

async function loadParcels(index:string) {
  const records = await loadJSON(index);
  if (!Array.isArray(records) || !records.length || records.length>MAX_SHIPMENTS) {
    throw new RangeError('到件清单超出限制');
  }
  const parcels: Parcel[] = [];
  let remaining = MAX_BYTES;
  for (const {label,owner,file} of records) {
    if (typeof file!=='string' || !file) {
      throw new RangeError('卷册条目缺少文件路径');
    }
    const bytes = await loadFile(file,remaining);
    remaining -= bytes.length;
    parcels.push({label,owner,bytes});
  }
  return parcels;
}

export async function run(cmd:string|undefined,args:string[]) {
  if (!cmd || cmd==='--help' || cmd==='help') {
    return {usage};
  }
  if (cmd==='make-volume') {
    expectArgs(args,2);
    const recipe = await loadJSON(args[0]!);
    if (!Array.isArray(recipe.entries) || recipe.entries.length>256) {
      throw new RangeError('卷册制作说明无效');
    }
    const entries=[];
    let remaining=MAX_BYTES;
    for (const row of recipe.entries) {
      const bytes = await loadFile(row.file,Math.min(64*1024,remaining));
      remaining -= bytes.length;
      entries.push({key:row.key,kind:row.kind,bytes});
    }
    const volume = packVolume(recipe.revision,entries);
    await storeFile(args[1]!,volume);
    return {bytes:volume.length};
  }
  if (cmd==='inspect') {
    expectArgs(args,1);
    const opened=scanVolume(await loadFile(args[0]!,MAX_BYTES));
    return {revision:opened.revision,entries:opened.entries.map(entry=>({
      key:entry.key,kind:entry.kind,state:entry.state,offset:entry.offset,bytes:entry.state==='ready'?entry.bytes.length:null,
    }))};
  }
  if (cmd==='catalog' || cmd==='issue') {
    expectArgs(args,cmd==='catalog'?2:4);
    const edition=await loadJSON(args[0]!);
    const parcels=await loadParcels(args[1]!);
    if (cmd==='issue') {
      const output = issueProof(edition,parcels,await loadJSON(args[2]!));
      await storeFile(args[3]!,output);
      return {bytes:output.length};
    }
    const guide = buildGuide(edition,parcels);
    return {id:guide.id,...guide.outcome,issuesToResolve:repairList(guide)};
  }
  if (cmd==='small-pack') {
    expectArgs(args,4);
    const edition = await loadJSON(args[0]!);
    const parcels = await loadParcels(args[1]!);
    const request = readSmallRequest(await loadJSON(args[2]!));
    const output = issueSmallParcel(edition,parcels,request);
    await storeFile(args[3]!,output);
    const report = verifySmallParcel(output);
    return {bytes:output.length,packet:report.id,marker:report.marker,access:report.access,
      groupBytes:report.declaredGroupBytes,ratio:report.ratio,withinThreeQuarters:report.withinThreeQuarters};
  }
  if (cmd==='small-verify') {
    expectArgs(args,1);
    return verifySmallParcel(await loadFile(args[0]!,SMALL_CAP));
  }
  if (cmd==='small-read') {
    expectArgs(args,1);
    return readSmallText(await loadFile(args[0]!,SMALL_CAP));
  }
  if (cmd==='small-media') {
    expectArgs(args,4);
    const raw = await loadFile(args[0]!,SMALL_CAP);
    const output = readSmallMedia(raw,args[1]!,number(args[2]!));
    await storeFile(args[3]!,output);
    return {bytes:output.length};
  }
  if (cmd==='reading-record') {
    if (args.length!==3 && args.length!==4) {
      throw new RangeError('阅读记录命令参数个数不符');
    }
    const report = verifySmallParcel(await loadFile(args[0]!,SMALL_CAP));
    let at: number | undefined;
    if (args[3]!==undefined) {
      if (!/^\d{1,16}$/.test(args[3]!)) {
        throw new RangeError('阅读记录时间要求为非负整数毫秒');
      }
      at = Number(args[3]);
      if (!Number.isSafeInteger(at)) {
        throw new RangeError('阅读记录时间超出安全整数范围');
      }
    }
    const record = recordReading(report,args[1]!,at);
    const output = Buffer.from(JSON.stringify(record,null,2)+'\n','utf8');
    await storeFile(args[2]!,output);
    return {bytes:output.length,id:record.id,access:record.access};
  }
  if (cmd==='catalog-check') {
    expectArgs(args,2);
    const expected = parseCatalog(await loadJSON(args[0]!));
    const received = parseCatalog(await loadJSON(args[1]!));
    return reconcileCatalogs(expected,received);
  }
  if (cmd==='make-film') {
    expectArgs(args,2);
    const specs=await loadJSON(args[0]!);
    if (!Array.isArray(specs) || specs.length>90) {
      throw new RangeError('不能制作这份影像目录');
    }
    let remaining=64*1024;
    const parts=[];
    for (const item of specs) {
      const bytes=await loadFile(item.file,remaining);
      remaining-=bytes.length;
      parts.push({starts:item.starts,ends:item.ends,bytes});
    }
    const result=packFilm(parts);
    await storeFile(args[1]!,result);
    return {bytes:result.length};
  }
  if (cmd==='verify-tour') {
    expectArgs(args,1);
    return reopenTour(await loadFile(args[0]!,TOUR_CAP));
  }
  if (cmd==='plan-tour' || cmd==='visit' || cmd==='issue-tour') {
    expectArgs(args,cmd==='plan-tour'?2:cmd==='visit'?4:5);
    const bytes=await loadFile(args[0]!,MAX_PROOF);
    const tour=await loadJSON(args[1]!);
    if (cmd==='plan-tour') {
      return planTour(verifyProof(bytes).guide,tour);
    }
    const events=await loadJSON(args[3]!);
    if (cmd==='visit') {
      return reviewVisit(planTour(verifyProof(bytes).guide,tour),args[2]!,events);
    }
    const frozen=freezeTour(bytes,{tour,observer:args[2]!,events});
    await storeFile(args[4]!,frozen);
    return {bytes:frozen.length};
  }
  if (cmd==='annotations' || cmd==='index' || cmd==='topic') {
    expectArgs(args,cmd==='annotations'?2:cmd==='index'?3:4);
    const opened=verifyProof(await loadFile(args[0]!,MAX_PROOF));
    const index=await loadJSON(args[1]!);
    if (!Array.isArray(index) || index.length>160) {
      throw new RangeError('展陈注释清单超出范围');
    }
    let remaining=128*1024;
    const notes=[];
    for (const input of index) {
      const {file,...row}=input;
      const text=await loadFile(file,Math.min(8192,remaining));
      remaining-=text.length;
      notes.push({...row,text});
    }
    const result=checkAnnotations(opened.guide,notes);
    if (cmd==='annotations') {
      return result;
    }
    const dictionary=buildTopicIndex(opened.guide,await loadJSON(args[2]!),result);
    return cmd==='index'?dictionary:lookupTopic(dictionary,args[3]!);
  }
  const counts: Record<string,number> = {verify:1,lookup:4,range:3,read:2,media:5,'film-range':6,station:4,compare:2};
  if (!Object.hasOwn(counts,cmd)) {
    throw new RangeError('未识别的导览命令：'+cmd);
  }
  expectArgs(args,counts[cmd]!);
  if (cmd==='verify') {
    // 同一 verify 命令同时打开旧版 GPR1 整包凭据与新版 GSP1 小件。
    const raw = await loadFile(args[0]!,SMALL_CAP);
    if (raw.subarray(0,SMALL_MARK.length).equals(SMALL_MARK)) {
      return verifySmallParcel(raw);
    }
    const proof = verifyProof(raw);
    return {id:proof.id,claims:proof.claims,...proof.guide.outcome};
  }
  const proof = verifyProof(await loadFile(args[0]!,MAX_PROOF));
  if (cmd==='lookup') {
    const revision=number(args[1]!);
    const kind=args[2];
    if (kind==='marker') {
      return checkTicket(proof.guide,{revision,marker:args[3]!});
    }
    if (kind==='page') {
      return checkTicket(proof.guide,{revision,page:number(args[3]!)});
    }
    throw new RangeError('查询类别只接受 marker 或 page');
  }
  if (cmd==='station') {
    return stationSheet(proof.guide,{station:args[1]!,firstPage:number(args[2]!),lastPage:number(args[3]!)});
  }
  if (cmd==='range') {
    return inspectPages(proof.guide,number(args[1]!),number(args[2]!));
  }
  if (cmd==='read') {
    return visibleText(proof.guide,args[1]!);
  }
  if (cmd==='media') {
    const output=extractMedia(proof.guide,args[1]!,args[2]!,number(args[3]!));
    await storeFile(args[4]!,output);
    return {bytes:output.length};
  }
  if (cmd==='film-range') {
    const raw=extractMedia(proof.guide,args[1]!,args[2]!,number(args[3]!));
    const from=args[4]==='0'?0:number(args[4]!);
    return filmWindow(raw,from,number(args[5]!));
  }
  const newer=verifyProof(await loadFile(args[1]!,MAX_PROOF));
  return differences(proof.guide,newer.guide);
}

export async function launch(argv:string[]) {
  try {
    const result=await run(argv[0],argv.slice(1));
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    return 0;
  } catch(error) {
    process.stderr.write(JSON.stringify({error:error instanceof Error?error.message:String(error)})+'\n');
    return 1;
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.exitCode=await launch(process.argv.slice(2));
}
