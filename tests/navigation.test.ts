import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,symlink,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packVolume,scanVolume} from '../src/booklet.js';
import {readEdition} from '../src/edition/manifest.js';
import {buildGuide,byPage,byMarker,extractMedia,differences} from '../src/reader/navigation.js';
import {checkTicket,inspectPages,repairList,visibleText} from '../src/reader/reader-desk.js';
import {issueProof,verifyProof} from '../src/receipt/guide-proof.js';
import {loadFile} from '../src/reader/local-files.js';
import {run} from '../src/main.js';
import {brokenFilm,collection,differentMedia,wrongMediaKind} from './collection.js';

test('纸本入口关联另一册影像，按原版范围核对',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,parcels);
  assert.deepEqual(guide.outcome.route.map(x=>x.status),['ready','ready']);
  assert.equal(byPage(guide,19)?.marker,'old-lane');
  assert.equal(byPage(guide,20),null);
  assert.equal(byPage(guide,22)?.marker,'old-market');
  assert.equal(byMarker(guide,'not-listed'),null);
  assert.equal(byMarker(guide,'old-lane')!.support[1]!.volume,'volume-b');
  assert.deepEqual(extractMedia(guide,'old-lane','volume-b',12),Buffer.from([1,7,4,2,0,67,30]));
  assert.deepEqual(visibleText(guide,'old-lane').decoded.map(x=>x.lines),[['上册：古巷'],['西巷入口','图中可见木门']]);
});

test('影像内容坏掉时两处独立章节仍可读，补件清单按涉及入口归并',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  assert.deepEqual(guide.outcome.route.map(x=>x.status),['chapter-only','chapter-only']);
  assert.deepEqual(guide.outcome.inventory.inventory[1]?.damaged.map(x=>[x.key,x.kind]),[[12,'media']]);
  assert.deepEqual(repairList(guide),[{volume:'volume-b',key:12,kind:'media',issue:'内容摘要不符',readers:['old-lane','old-market']}]);
  assert.throws(()=>extractMedia(guide,'old-lane','volume-b',12),/没有可导出/);
  assert.deepEqual(visibleText(guide,'old-market').decoded.map(x=>x.lines),[['下册：旧市']]);
  const claim=issueProof(edition,[parcels[0]!,brokenFilm(parcels[1]!)],['old-market','old-lane']);
  assert.deepEqual(verifyProof(claim).claims.map(x=>x.status),['chapter-only','chapter-only']);
});

test('图文与影像内容接错时不会误用同条号的另一个结果',()=>{
  const {edition,parcels}=collection();
  const wrong=buildGuide(edition,[parcels[0]!,wrongMediaKind(parcels[1]!,8)]);
  assert.equal(wrong.outcome.route[0]!.support[1]!.state,'kind-mismatch');
  const another=buildGuide(edition,[parcels[0]!,differentMedia(parcels[1]!,8)]);
  assert.equal(another.outcome.route[0]!.support[1]!.state,'different-content');
  assert.equal(another.outcome.route[0]!.main.state,'ready');
  assert.throws(()=>extractMedia(another,'old-market','volume-b',12),/没有可导出/);
});

test('印刷版没有注册的页段和有章节无影像的页段分列',()=>{
  const {edition,parcels}=collection();
  const guide=buildGuide(edition,[parcels[0]!,brokenFilm(parcels[1]!)]);
  assert.deepEqual(inspectPages(guide,18,41),[
    {from:18,through:19,status:'chapter-only',marker:'old-lane'},
    {from:20,through:21,status:'no-print-marker',marker:null},
    {from:22,through:39,status:'chapter-only',marker:'old-market'},
    {from:40,through:41,status:'no-print-marker',marker:null},
  ]);
  assert.equal(checkTicket(guide,{revision:7,page:18}).verdict,'wrong-edition');
  assert.equal(checkTicket(guide,{revision:8,page:20}).verdict,'unlisted');
  assert.equal(checkTicket(guide,{revision:8,marker:'old-market'}).verdict,'chapter-only');
  assert.throws(()=>inspectPages(guide,40,39),/有效的页码/);
  assert.throws(()=>checkTicket(guide,{revision:8,marker:'old-market',page:25}),/之一/);
});

test('另外的印刷版、不同值守台和整卷头损坏均明确报告',()=>{
  const {edition,parcels}=collection();
  const newer=collection(9).parcels;
  const damaged={...parcels[1]!,bytes:Buffer.from(parcels[1]!.bytes)};
  damaged.bytes[6]^=0x40;
  const supplied=[parcels[0]!,parcels[0]!,newer[1]!,{...parcels[1]!,owner:'unknown-desk'},damaged];
  const guide=buildGuide(edition,supplied);
  assert.equal(guide.outcome.inventory.retransmitted,1);
  assert.deepEqual(new Set(guide.outcome.inventory.issues.map(x=>x.reason)),
    new Set(['different-edition','wrong-owner','damaged-volume']));
  assert.equal(byMarker(guide,'old-lane')?.status,'chapter-only');
  assert.equal(byMarker(guide,'old-market')?.status,'unavailable');
  assert.throws(()=>issueProof(edition,supplied,['old-market']),/没有可核验/);
});

test('同卷同版处于冲突时无法续用任意原件，重排收件顺序不影响归档',()=>{
  const {edition,parcels}=collection();
  const choices=[...parcels,differentMedia(parcels[1]!,8)];
  const guide=buildGuide(edition,choices);
  assert.deepEqual(guide.outcome.inventory.issues.map(x=>x.reason),['ambiguous-volume','ambiguous-volume']);
  assert.equal(guide.id,buildGuide(edition,[...choices].reverse()).id);
  assert.deepEqual(issueProof(edition,choices,['old-lane']),issueProof(edition,[...choices].reverse(),['old-lane']));
  assert.equal(verifyProof(issueProof(edition,choices,['old-lane'])).claims[0]?.status,'chapter-only');
});

test('明确拒绝相交页码、重号和未登记引用',()=>{
  const {edition}=collection();
  assert.throws(()=>readEdition({...edition,starts:[edition.starts[0]!,{...edition.starts[1]!,from:19}]}),/范围相交/);
  assert.throws(()=>readEdition({...edition,starts:[edition.starts[0]!,{...edition.starts[1]!,marker:'old-lane'}]}),/入口号重复/);
  assert.throws(()=>readEdition({...edition,volumes:edition.volumes.slice(0,1)}),/未登记/);
  const a=edition.starts[0]!;
  assert.throws(()=>readEdition({...edition,starts:[{...a,supporting:[a.supporting[0]!,a.supporting[0]!]}]}),/重复登记/);
});

test('更新纸本布局时分别查出变更和新增，旧凭据可独立复算',()=>{
  const initial=collection();
  const added=collection(9);
  added.edition.starts[0]!.from=2;
  added.edition.starts[0]!.through=20;
  added.edition.starts.push({...added.edition.starts[1]!,marker:'new-house',from:42,through:45,supporting:[]});
  const old=issueProof(initial.edition,initial.parcels,['old-lane']);
  const newProof=issueProof(added.edition,added.parcels,['new-house','old-lane']);
  const a=verifyProof(old),b=verifyProof(newProof);
  assert.deepEqual(differences(a.guide,b.guide).map(x=>[x.marker,x.change]),[['new-house','introduced'],['old-lane','revised']]);
  assert.equal(byPage(a.guide,1)?.marker,'old-lane');
  assert.equal(byPage(b.guide,1),null);
  assert.throws(()=>verifyProof(newProof.subarray(0,-3)),/整体摘要/);
});

test('内容摘要失败可以跳过，无法确认的条目头拒绝余下字节',()=>{
  const {parcels}=collection();
  const bytes=Buffer.from(parcels[0]!.bytes);
  const header=40;
  bytes[header+3]^=1;
  assert.throws(()=>scanVolume(bytes),/条目头摘要/);
  const valid=packVolume(3,[{key:1,kind:'chapter',bytes:Buffer.from('读本')}]);
  assert.equal(scanVolume(valid).entries.length,1);
  assert.throws(()=>packVolume(3,[{key:1,kind:'chapter',bytes:Buffer.alloc(65537)}]),/条目长度/);
});

test('公开命令可在源文件拿走后回查凭据并导出允许的内容',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'guide-test-'));
  try {
    const {edition,parcels}=collection();
    const src=parcels.map(row=>({...row,file:join(dir,row.label)}));
    await Promise.all(src.map(row=>writeFile(row.file,row.bytes)));
    const pages=join(dir,'pages.json'), shipped=join(dir,'shipped.json');
    const chosen=join(dir,'chosen.json'), proof=join(dir,'frozen.gpr'), media=join(dir,'local.media');
    await writeFile(pages,JSON.stringify(edition));
    await writeFile(shipped,JSON.stringify(src.map(({bytes:_bytes,...rest})=>rest)));
    await writeFile(chosen,JSON.stringify(['old-lane','old-market']));
    await run('issue',[pages,shipped,chosen,proof]);
    assert.equal(verifyProof(await readFile(proof)).claims.length,2);
    await Promise.all(src.map(row=>rm(row.file)));
    assert.deepEqual(await run('lookup',[proof,'7','page','20']),{revision:7,found:null,verdict:'wrong-edition'});
    await run('media',[proof,'old-lane','volume-b','12',media]);
    assert.deepEqual(await readFile(media),Buffer.from([1,7,4,2,0,67,30]));
    await symlink(proof,join(dir,'shortcut'));
    await assert.rejects(loadFile(join(dir,'shortcut'),1_000_000),/普通文件/);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
