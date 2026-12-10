import assert from 'node:assert/strict';
import { buildGuide,byPage } from '../src/reader/navigation.js';
import { repairList,visibleText } from '../src/reader/reader-desk.js';
import { issueProof,verifyProof } from '../src/receipt/guide-proof.js';
import { brokenFilm,collection } from '../tests/collection.js';

const {edition,parcels}=collection();
const before=buildGuide(edition,parcels);
assert.equal(byPage(before,18)?.status,'ready');
assert.equal(byPage(before,26)?.status,'ready');
const replacement=[parcels[0]!,brokenFilm(parcels[1]!)];
const latest=buildGuide(edition,replacement);
assert.equal(byPage(latest,18)?.status,'chapter-only');
assert.equal(byPage(latest,26)?.status,'chapter-only');
assert.deepEqual(repairList(latest).map(x=>x.readers),[['old-lane','old-market']]);
const stored=verifyProof(issueProof(edition,replacement,['old-lane','old-market']));
assert.equal(stored.guide.id,latest.id);
assert.deepEqual(visibleText(stored.guide,'old-market').decoded[0]?.lines,['下册：旧市']);
assert.equal(byPage(stored.guide,26)?.support[0]?.state,'damaged');
console.log(JSON.stringify({entries:stored.claims.length,partial:stored.claims.filter(s=>s.status!=='ready').length,
  mediaRepair:repairList(stored.guide)[0]?.key,proof:stored.id}));
