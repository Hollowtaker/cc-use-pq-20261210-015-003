import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { filmWindow,packFilm,scanFilm } from '../src/catalog/film.js';
import { planTour,readTour,whereAt,type Tour } from '../src/edition/exhibit-routes.js';
import { buildGuide } from '../src/reader/navigation.js';
import { issueProof } from '../src/receipt/guide-proof.js';
import { freezeTour,reopenTour } from '../src/receipt/tour-proof.js';
import { reviewVisit,type VisitEvent } from '../src/reader/visit-journal.js';
import { checkAnnotations,type Note } from '../src/reader/annotation.js';
import { buildTopicIndex,lookupTopic } from '../src/reader/topic-index.js';
import { stationSheet } from '../src/reader/station.js';
import {brokenFilm,collection} from './collection.js';

const clips=[
  {starts:0,ends:200,bytes:Buffer.from([1,2,3,4,5,6])},
  {starts:250,ends:350,bytes:Buffer.from([9,8,7,6])},
  {starts:350,ends:700,bytes:Buffer.from([22,44,66,88,100])},
];

const tour:Tour={
  name:'daily-tour',
  revision:8,
  period:15,
  stops:[
    {marker:'old-lane',label:'古巷',duration:8,mandatory:true,requiresMedia:true},
    {marker:'old-market',label:'旧市',duration:4,mandatory:true,requiresMedia:false},
  ],
};

const events:VisitEvent[]=[
  {index:1,observer:'reader',at:0,marker:'old-lane',action:'arrival'},
  {index:2,observer:'reader',at:1,marker:'old-lane',action:'read'},
  {index:3,observer:'reader',at:6,marker:'old-lane',action:'play'},
  {index:4,observer:'reader',at:8,marker:'old-market',action:'arrival'},
  {index:5,observer:'reader',at:11,marker:'old-market',action:'read'},
];

function sha(data:Buffer) {
  return createHash('sha256').update(data).digest();
}

function archive(markers=['old-lane','old-market']) {
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,parcels);
  return {guide,proof:issueProof(edition,parcels,markers)};
}

function noteFor(id:string, text:string, extra:Partial<Note>={}):Note {
  const {guide}=archive();
  const stop=guide.outcome.route[0]!;
  return {id,marker:stop.marker,editor:'story-desk',revision:8,chapter:stop.main.fingerprint!,
    mime:'gloss',text:Buffer.from(text),...extra};
}

test('影像目录按独立字节记录合成片段，时间空白不可自动补齐',()=>{
  const bytes=packFilm(clips);
  const opened=scanFilm(bytes);
  assert.equal(opened.duration,700);
  assert.equal(opened.truncated,false);
  assert.deepEqual(opened.frames.map(x=>x.bytes),clips.map(x=>x.bytes));
  assert.equal(opened.frames[1]?.offset,opened.frames[0]!.offset+6);
  const timeline=filmWindow(bytes,180,420);
  assert.equal(timeline.verified,190);
  assert.equal(timeline.complete,false);
  assert.deepEqual(timeline.locations.map(x=>[x.from,x.until,x.state]),[
    [180,200,'ready'],[200,250,'no-segment'],[250,350,'ready'],[350,420,'ready'],
  ]);
  assert.equal(filmWindow(bytes,250,700).complete,true);
});

test('目录确定时内部局部坏片和截断都不影响前段',()=>{
  const bytes=packFilm(clips);
  const offset=scanFilm(bytes).frames[1]!.offset;
  const pattern=Buffer.from(bytes).subarray(0,-3);
  pattern[offset+2]^=0x02;
  const recovered=scanFilm(pattern);
  assert.equal(recovered.truncated,true);
  assert.deepEqual(recovered.frames.map(x=>x.state),['ready','damaged','truncated']);
  assert.equal(filmWindow(pattern,0,700).verified,200);
  assert.equal(filmWindow(pattern,0,200).complete,true);
  assert.equal(filmWindow(pattern,350,700).verified,0);
  assert.throws(()=>filmWindow(pattern,701,700),/时间范围/);
});

test('重叠影像区段或不完整目录不能提供可用位置',()=>{
  const bytes=packFilm(clips);
  const changed=Buffer.from(bytes);
  changed[22]^=1;
  assert.throws(()=>scanFilm(changed),/目录不完整/);
  assert.throws(()=>scanFilm(bytes.subarray(0,20)),/目录不完整|文件头/);
  assert.throws(()=>scanFilm(Buffer.concat([bytes,Buffer.from([0])])),/尾部/);
  const overlapping=[clips[0]!,{...clips[1]!,starts:198}];
  assert.throws(()=>packFilm(overlapping),/区段时间/);
  assert.throws(()=>packFilm([{...clips[0]!,bytes:Buffer.alloc(65536)}]),/有效的合成/);
  assert.throws(()=>packFilm([]),/区段数量/);
});

test('安排场次时先给必经站留出分钟预算',()=>{
  const {guide}=archive();
  const optional={...tour.stops[0]!,mandatory:false,requiresMedia:false,duration:12};
  const plan=planTour(guide,{...tour,stops:[optional,tour.stops[1]!]});
  assert.equal(plan.approved,true);
  assert.deepEqual(plan.selected.map(x=>[x.marker,x.from,x.until]),[['old-market',0,4]]);
  assert.deepEqual(plan.omitted,[{order:1,marker:'old-lane',reason:'session-budget',blocks:false}]);
  assert.equal(whereAt(plan,3)?.marker,'old-market');
  assert.equal(whereAt(plan,4),null);
  assert.throws(()=>whereAt(plan,15),/超出本场/);
});

test('需要影像的场次不能误把只剩章节当作多媒体正常',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  const plan=planTour(guide,tour);
  assert.equal(plan.approved,false);
  assert.deepEqual(plan.omitted,[{order:1,marker:'old-lane',reason:'media-unavailable',blocks:true}]);
  assert.deepEqual(plan.selected.map(x=>[x.marker,x.mode]),[['old-market','chapter']]);
  const narrow=planTour(guide,{...tour,stops:[tour.stops[1]!]});
  assert.equal(narrow.approved,true);
  assert.throws(()=>readTour({...tour,stops:[tour.stops[0]!,tour.stops[0]!]}),/登记重复/);
  assert.throws(()=>planTour(guide,{...tour,revision:9}),/版号不同/);
});

test('场次足够容纳两个站点并保留各自的实际到访',()=>{
  const {guide}=archive();
  const plan=planTour(guide,tour);
  assert.equal(plan.used,12);
  assert.deepEqual(plan.selected.map(x=>[x.marker,x.from,x.until]),[['old-lane',0,8],['old-market',8,12]]);
  const visited=reviewVisit(plan,'reader',events);
  assert.equal(visited.completed,true);
  assert.deepEqual(visited.unconfirmed,[]);
  assert.deepEqual(visited.events.map(x=>x.status),Array(5).fill('confirmed'));
  assert.deepEqual(visited.findings,[]);
  assert.equal(whereAt(plan,8)?.marker,'old-market');
});

test('没有到场或在错误站点的事件得出不同原因',()=>{
  const {guide}=archive();
  const plan=planTour(guide,tour);
  const altered=events.map(x=>x.index===1?{...x,observer:'outsider'}:x);
  altered[3]={...altered[3]!,at:7};
  const verdict=reviewVisit(plan,'reader',altered);
  assert.equal(verdict.completed,false);
  assert.deepEqual(verdict.findings.map(x=>x.reason),
    ['unknown-observer','no-arrival','no-arrival','before-booking','no-arrival']);
  assert.deepEqual(verdict.unconfirmed,
    [{marker:'old-lane',missing:['arrival','read','play']},{marker:'old-market',missing:['arrival','read']}]);
  assert.throws(()=>reviewVisit(plan,'reader',[events[0]!,events[0]!]),/顺序/);
});

test('章节导览不能核准没有影像时声称完成的播放',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  const plan=planTour(guide,{...tour,stops:[tour.stops[1]!]});
  const short:VisitEvent[]=[
    {index:1,observer:'reader',at:0,marker:'old-market',action:'arrival'},
    {index:2,observer:'reader',at:1,marker:'old-market',action:'read'},
    {index:3,observer:'reader',at:2,marker:'old-market',action:'play'},
  ];
  const report=reviewVisit(plan,'reader',short);
  assert.equal(report.completed,false);
  assert.deepEqual(report.findings,[{index:3,reason:'no-media'}]);
  assert.equal(reviewVisit(plan,'reader',short.slice(0,2)).completed,true);
  const outside=reviewVisit(plan,'reader',[...short.slice(0,2),{...short[2]!,at:7}]);
  assert.deepEqual(outside.findings,[{index:3,reason:'outside-stop'}]);
});

test('离线场次凭据保留原有导览和到访结论',()=>{
  const {proof}=archive();
  const binary=freezeTour(proof,{tour,observer:'reader',events});
  const reopened=reopenTour(binary);
  assert.equal(reopened.plan.tour.name,tour.name);
  assert.equal(reopened.visit.completed,true);
  assert.deepEqual(reopened.visit.events.map(x=>x.event),events);
  assert.equal(reopened.fingerprint,sha(binary).toString('hex'));
  assert.throws(()=>reopenTour(binary.subarray(0,-10)),/字节边界/);
  assert.throws(()=>freezeTour(archive(['old-market']).proof,{tour,observer:'reader',events}),/入口授权/);
  assert.throws(()=>freezeTour(proof,{tour,observer:'reader',events:events.slice(1)}),/场次未完成/);
});

test('改写场次记录然后补全外部摘要仍不能声称已复算',()=>{
  const {proof}=archive();
  const binary=freezeTour(proof,{tour,observer:'reader',events});
  const pos=binary.indexOf(Buffer.from('"observer":"reader"'));
  assert.ok(pos>0);
  binary[pos+12]=102;
  assert.throws(()=>reopenTour(binary),/整体摘要/);
  const body=binary.subarray(0,-32);
  assert.throws(()=>reopenTour(Buffer.concat([body,sha(body)])),/未能复算|到访记录/);
});

test('独立注释必须引用现版实际可读的章节，换版旧条目不能流入',()=>{
  const {guide}=archive();
  const note=noteFor('first','木门外是街道');
  const wrong=noteFor('different-edition','旧版说明',{revision:7});
  const wrongLink=noteFor('mismatch','不存在',{chapter:'a'.repeat(64)});
  const unlisted=noteFor('unlisted','没有入口',{marker:'other'});
  const notes=[wrongLink,note,wrong,unlisted,note];
  const review=checkAnnotations(guide,notes);
  assert.deepEqual(review.accepted.map(x=>[x.id,x.content]),[['first','木门外是街道']]);
  assert.deepEqual(review.issues.map(x=>[x.id,x.reason]),[
    ['different-edition','wrong-edition'],['mismatch','wrong-chapter'],['unlisted','missing-main'],
  ]);
  assert.equal(review.duplicates,1);
  assert.deepEqual(checkAnnotations(guide,[...notes].reverse()),review);
});

test('同注释单号碰到不同文字须扣留，无效编码单独报告',()=>{
  const {guide}=archive();
  const badText=noteFor('bad','',{text:Buffer.from([0xff,0x80])});
  const first=noteFor('same','先来说明');
  const second=noteFor('same','冲突说明');
  const results=checkAnnotations(guide,[first,second,badText]);
  assert.deepEqual(results.accepted,[]);
  assert.deepEqual(results.issues.map(x=>x.reason),['bad-text','ambiguous-note']);
  assert.throws(()=>checkAnnotations(guide,[noteFor('big','',{text:Buffer.alloc(8193)})]),/凭条无效/);
});

test('主题索引按可引用的实际正文、说明和注释登记，不跨版借文字',()=>{
  const {guide}=archive();
  const note=noteFor('language','街道旁有民居');
  const checked=checkAnnotations(guide,[note]);
  const candidates=[
    {marker:'old-lane',section:'chapter',topic:'history',phrase:'古巷',firstPage:2},
    {marker:'old-lane',section:'caption',topic:'architecture',phrase:'木门',firstPage:4},
    {marker:'old-lane',section:'annotation',topic:'people',phrase:'民居',firstPage:5},
    {marker:'old-lane',section:'chapter',topic:'false-match',phrase:'木门',firstPage:6},
    {marker:'old-lane',section:'annotation',topic:'early',phrase:'民居',firstPage:25},
  ];
  const result=buildTopicIndex(guide,candidates,checked);
  assert.deepEqual(result.indexed.map(x=>x.stage),['chapter','caption','annotation']);
  assert.deepEqual(result.missing.map(x=>x.reason),['phrase-not-found','marker-unavailable']);
  assert.equal(lookupTopic(result,'木门').entries[0]?.stage,'caption');
  assert.equal(lookupTopic(result,'陌生地').total,0);
  assert.throws(()=>lookupTopic(result,'木门',61),/条数超限/);
  const second=collection(9);
  assert.throws(()=>buildTopicIndex(buildGuide(second.edition,second.parcels),candidates,checked),/版次不一致/);
});

test('现场站点按授权页范围查未列入页码和依赖别册的坏影像',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  const sheet=stationSheet(guide,{station:'exhibit',firstPage:17,lastPage:22});
  assert.equal(sheet.station,'exhibit');
  assert.deepEqual(sheet.mediaMissing.map(x=>[x.from,x.through]),[[17,19],[22,22]]);
  assert.deepEqual(sheet.unlisted.map(x=>[x.from,x.through]),[[20,21]]);
  assert.equal(sheet.selected.length,2);
  assert.deepEqual(sheet.defects[0]?.readers,['old-lane','old-market']);
  assert.deepEqual(sheet.available,[]);
  assert.throws(()=>stationSheet(guide,{station:'open desk',firstPage:17,lastPage:19}),/标识无效/);
});

test('只划到一个纸本入口时，同一个损坏件只列影响本站的部分',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  const first=stationSheet(guide,{station:'first',firstPage:1,lastPage:19});
  const second=stationSheet(guide,{station:'second',firstPage:22,lastPage:39});
  assert.deepEqual(first.selected.map(x=>x.marker),['old-lane']);
  assert.deepEqual(first.defects[0]?.readers,['old-lane']);
  assert.deepEqual(second.selected.map(x=>x.marker),['old-market']);
  assert.deepEqual(second.defects[0]?.readers,['old-market']);
  assert.equal(first.defects[0]?.key,second.defects[0]?.key);
});

test('同一个已确认的影像时刻在范围边界仍指向真实片段源位置',()=>{
  const bytes=packFilm(clips);
  for(const frame of scanFilm(bytes).frames) {
    const visited=filmWindow(bytes,frame.starts,frame.starts+1);
    assert.equal(visited.complete,true);
    assert.equal(visited.locations[0]?.offset,frame.offset);
    const last=filmWindow(bytes,frame.ends-1,frame.ends);
    assert.equal(last.complete,true);
    assert.equal(visited.locations[0]?.bytes,last.locations[0]?.bytes);
  }
  assert.equal(filmWindow(bytes,700,701).verified,0);
  assert.equal(filmWindow(bytes,200,250).complete,false);
});

test('影片全部切分点的已接受范围与真实长度一致',()=>{
  const bytes=packFilm(clips);
  const headers=scanFilm(bytes).frames;
  for(const size of headers.flatMap(x=>[x.offset,x.offset+1,x.offset+x.size])) {
    const plan=scanFilm(bytes.subarray(0,size));
    const expected=headers.filter(x=>x.offset+x.size<=size);
    assert.deepEqual(plan.frames.filter(x=>x.state==='ready').map(x=>x.starts),expected.map(x=>x.starts));
    assert.equal(plan.truncated,size!==bytes.length);
    const covered=filmWindow(bytes.subarray(0,size),0,700);
    assert.equal(covered.verified,expected.reduce((sum,x)=>sum+x.ends-x.starts,0));
  }
});

test('场次时间不足时记录未安排的必经站及实际通过的访问',()=>{
  const {guide}=archive();
  const plan=planTour(guide,{...tour,period:11});
  assert.equal(plan.approved,false);
  assert.deepEqual(plan.omitted,[{order:2,marker:'old-market',reason:'session-budget',blocks:true}]);
  const report=reviewVisit(plan,'reader',events.slice(0,3));
  assert.equal(report.events.every(x=>x.status==='confirmed'),true);
  assert.equal(report.completed,false);
  assert.deepEqual(report.findings,[]);
  assert.deepEqual(report.unconfirmed,[]);
});

test('新增外来注释不能让不可读章节出现在索引结果里',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[1]!]);
  const claims=checkAnnotations(guide,[noteFor('output','朴素的木门')]);
  const result=buildTopicIndex(guide,[
    {marker:'old-lane',section:'annotation',topic:'wood',phrase:'木门',firstPage:5},
  ],claims);
  assert.deepEqual(claims.issues,[{id:'output',marker:'old-lane',reason:'missing-main'}]);
  assert.equal(result.indexed.length,0);
  assert.equal(result.missing[0]?.reason,'marker-unavailable');
});

test('主题索引对文本边界和重复登记有明确处理',()=>{
  const {guide}=archive();
  const annotation=checkAnnotations(guide,[noteFor('tag','展区 Ａ 段')]);
  const input={marker:'old-lane',section:'annotation',topic:'area',phrase:'Ａ',firstPage:7};
  const index=buildTopicIndex(guide,[input],annotation);
  assert.equal(index.indexed[0]?.phrase,'A');
  assert.equal(lookupTopic(index,'Ａ').total,1);
  assert.throws(()=>buildTopicIndex(guide,[input,{...input,phrase:'A'}],annotation),/词条重复/);
  assert.throws(()=>lookupTopic(index,'\n'),/查询词无效/);
});

test('实际导览时间早于纸本首站的入场记录仍可保留',()=>{
  const plan=planTour(archive().guide,tour);
  const ready=reviewVisit(plan,'reader',events);
  assert.equal(ready.events[0]?.event.at,0);
  assert.equal(ready.events[0]?.event.action,'arrival');
  assert.equal(ready.completed,true);
});
