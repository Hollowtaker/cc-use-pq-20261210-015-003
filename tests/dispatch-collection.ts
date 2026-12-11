import { packVolume } from '../src/booklet.js';
import { fingerprint, type Edition, type Link } from '../src/edition/manifest.js';
import type { Parcel } from '../src/catalog/stock.js';
import { packSmallParcel, type SmallRequest } from '../src/dispatch/small-parcel.js';
import type { Catalog } from '../src/dispatch/reconcile.js';

/**
 * pq-20261210-015-003 的演练世界：
 * 同一印次（第 15 次）有两个纸本入口 north-gate / south-gate，
 * 库房日常整包由大卷 compendium、跨卷影像卷 cross-images 和大量旁支 annex 组成。
 */
export const DISPATCH_REVISION = 15;
export const DISPATCH_GROUP = 'pq-20261210-015-003';
export const NORTH = 'north-gate';
export const SOUTH = 'south-gate';

export const NORTH_BODY = Buffer.from('北门入口正文：同一印次第15次的北院门章节，记述木门、石阶与通向跨卷石桥的路线。UNIQUE-NORTH-BODY-7f3a9c');
export const NORTH_CAPTION = Buffer.from('北门图注（本站仅供参考）：图中可见木门、石阶与跨卷石桥示意。UNIQUE-NORTH-CAPTION-9c21e4');
export const SOUTH_BODY = Buffer.from('南门入口正文：同一印次第15次的南门市井章节，记述牌楼、摊贩与旧市导览路线。UNIQUE-SOUTH-BODY-4b88d1');
export const SOUTH_CAPTION = Buffer.from('南门图注：牌楼、摊贩与跨卷影像中的街市全景。UNIQUE-SOUTH-CAPTION-6d02f8');

export function syntheticMedia(seed: number, size: number): Buffer {
  const out = Buffer.alloc(size);
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < size; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

export const NORTH_FILM = syntheticMedia(701, 1500);
export const SOUTH_FILM = syntheticMedia(702, 1800);

function sideBytes(seed: string, size: number): Buffer {
  const base = Buffer.from('旁支合订资料-' + seed + '-撒叶页内容，与两个申请入口无关。', 'utf8');
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) {
    out[i] = base[i % base.length]!;
  }
  return out;
}

function link(volume: string, key: number, kind: Link['kind'], bytes: Buffer, necessity?: Link['necessity']): Link {
  return {volume, key, kind, digest: fingerprint(bytes), ...(necessity ? {necessity} : {})};
}

export interface DispatchWorld {
  edition: Edition;
  parcels: Parcel[];
  groupBytes: number;
  northRequest: SmallRequest;
  southRequest: SmallRequest;
  northCompleteRequest: SmallRequest;
  southCompleteRequest: SmallRequest;
  expectedCatalogs: {
    north: Link[];
    south: Link[];
  };
  variants: {
    makeup: Buffer;
    wrongEdition: Buffer;
    corrupt: Buffer;
    scopeLeak: Buffer;
  };
  catalogFiles: {
    expectedSouth: Catalog;
    receivedMakeup: Catalog;
    receivedWrongEdition: Catalog;
    receivedCorrupt: Catalog;
  };
}

export function dispatchWorld(): DispatchWorld {
  const compendiumBytes = packVolume(DISPATCH_REVISION, [
    {key: 101, kind: 'chapter', bytes: NORTH_BODY},
    {key: 102, kind: 'caption', bytes: NORTH_CAPTION},
    {key: 201, kind: 'chapter', bytes: SOUTH_BODY},
    {key: 202, kind: 'caption', bytes: SOUTH_CAPTION},
    ...Array.from({length: 36}, (_, i) => ({key: 300 + i, kind: 'chapter' as const, bytes: sideBytes('comp-' + i, 2048)})),
  ]);
  const imagesBytes = packVolume(DISPATCH_REVISION, [
    {key: 701, kind: 'media', bytes: NORTH_FILM},
    {key: 702, kind: 'media', bytes: SOUTH_FILM},
    ...Array.from({length: 10}, (_, i) => ({key: 720 + i, kind: 'media' as const, bytes: sideBytes('img-' + i, 1024)})),
  ]);
  const annexBytes = packVolume(DISPATCH_REVISION,
    Array.from({length: 24}, (_, i) => ({key: 900 + i, kind: 'caption' as const, bytes: sideBytes('annex-' + i, 1024)})));

  const parcels: Parcel[] = [
    {label: 'compendium', owner: 'bindery', bytes: compendiumBytes},
    {label: 'cross-images', owner: 'image-vault', bytes: imagesBytes},
    {label: 'annex', owner: 'side-racks', bytes: annexBytes},
  ];
  const edition: Edition = {
    revision: DISPATCH_REVISION,
    volumes: [
      {label: 'compendium', owner: 'bindery'},
      {label: 'cross-images', owner: 'image-vault'},
      {label: 'annex', owner: 'side-racks'},
    ],
    starts: [
      {
        marker: NORTH, from: 1, through: 18,
        main: link('compendium', 101, 'chapter', NORTH_BODY),
        supporting: [
          link('compendium', 102, 'caption', NORTH_CAPTION, 'reference'),
          link('cross-images', 701, 'media', NORTH_FILM),
        ],
      },
      {
        marker: SOUTH, from: 30, through: 47,
        main: link('compendium', 201, 'chapter', SOUTH_BODY),
        supporting: [
          link('compendium', 202, 'caption', SOUTH_CAPTION, 'reference'),
          link('cross-images', 702, 'media', SOUTH_FILM, 'required'),
        ],
      },
    ],
  };

  // 第一份交接：北门，挪走“本站仅供参考”的图注（正文与必需跨卷影像仍在）。
  const northRequest: SmallRequest = {
    marker: NORTH, group: DISPATCH_GROUP, omit: ['compendium/102'],
    policies: {'compendium/102': 'reference'},
  };
  // 第二份交接：南门，挪走一份确实相关的跨卷影像（702 为南门导览必需）。
  const southRequest: SmallRequest = {
    marker: SOUTH, group: DISPATCH_GROUP, omit: ['cross-images/702'],
    policies: {'compendium/202': 'reference', 'cross-images/702': 'required'},
  };
  const northCompleteRequest: SmallRequest = {marker: NORTH, group: DISPATCH_GROUP};
  const southCompleteRequest: SmallRequest = {marker: SOUTH, group: DISPATCH_GROUP};

  const southCompSlice: Parcel = {
    label: 'compendium', owner: 'bindery',
    bytes: packVolume(DISPATCH_REVISION, [
      {key: 201, kind: 'chapter', bytes: SOUTH_BODY},
      {key: 202, kind: 'caption', bytes: SOUTH_CAPTION},
    ]),
  };

  // 本版补交：同版同摘要的 702 影像改由新卷 cross-images-resend / image-vault-resend 交接。
  const makeupMediaSlice: Parcel = {
    label: 'cross-images-resend', owner: 'image-vault-resend',
    bytes: packVolume(DISPATCH_REVISION, [{key: 702, kind: 'media', bytes: SOUTH_FILM}]),
  };
  const makeup = packSmallParcel({
    edition, marker: SOUTH, slices: [southCompSlice, makeupMediaSlice],
    request: {marker: SOUTH, group: DISPATCH_GROUP}, groupBytes: parcels.reduce((s, p) => s + p.bytes.length, 0),
  });

  // 错版：收到的跨卷影像卷印次为 16，条目字节本身仍是合成内容。
  const wrongMediaSlice: Parcel = {
    label: 'cross-images', owner: 'image-vault',
    bytes: packVolume(16, [{key: 702, kind: 'media', bytes: SOUTH_FILM}]),
  };
  const wrongEdition = packSmallParcel({
    edition, marker: SOUTH, slices: [southCompSlice, wrongMediaSlice],
    request: {marker: SOUTH, group: DISPATCH_GROUP}, groupBytes: parcels.reduce((s, p) => s + p.bytes.length, 0),
  });

  // 损坏：同版同归属，但 702 载荷翻转一个字节，卷内条目摘要不再相符。
  const corruptMediaRaw = packVolume(DISPATCH_REVISION, [{key: 702, kind: 'media', bytes: SOUTH_FILM}]);
  const corruptOffset = (() => {
    // 与 booklet 的记录布局一致：卷头 8+32，条目头 38+32 后为载荷起点。
    return 8 + 32 + 38 + 32;
  })();
  corruptMediaRaw[corruptOffset]! ^= 0xff;
  const corruptMediaSlice: Parcel = {label: 'cross-images', owner: 'image-vault', bytes: corruptMediaRaw};
  const corrupt = packSmallParcel({
    edition, marker: SOUTH, slices: [southCompSlice, corruptMediaSlice],
    request: {marker: SOUTH, group: DISPATCH_GROUP}, groupBytes: parcels.reduce((s, p) => s + p.bytes.length, 0),
  });

  // 范围违规：北门申请的小件里塞入南门正文（未选入口的正文）。
  const leakSlice: Parcel = {
    label: 'compendium', owner: 'bindery',
    bytes: packVolume(DISPATCH_REVISION, [
      {key: 101, kind: 'chapter', bytes: NORTH_BODY},
      {key: 201, kind: 'chapter', bytes: SOUTH_BODY},
    ]),
  };
  const scopeLeak = packSmallParcel({
    edition, marker: NORTH, slices: [leakSlice],
    request: {marker: NORTH, group: DISPATCH_GROUP},
  });

  const expectedSouth: Catalog = {
    revision: DISPATCH_REVISION, label: 'south-gate-application',
    items: [
      {volume: 'compendium', owner: 'bindery', key: 201, kind: 'chapter', digest: fingerprint(SOUTH_BODY)},
      {volume: 'compendium', owner: 'bindery', key: 202, kind: 'caption', digest: fingerprint(SOUTH_CAPTION)},
      {volume: 'cross-images', owner: 'image-vault', key: 702, kind: 'media', digest: fingerprint(SOUTH_FILM)},
    ],
  };
  const catalogFiles: DispatchWorld['catalogFiles'] = {
    expectedSouth,
    receivedMakeup: {
      revision: DISPATCH_REVISION, label: 'resend-catalog',
      items: [
        expectedSouth.items[0], expectedSouth.items[1],
        {volume: 'cross-images-resend', owner: 'image-vault-resend', key: 702, kind: 'media',
          digest: fingerprint(SOUTH_FILM), state: 'ready'},
      ],
    },
    receivedWrongEdition: {
      revision: 16, label: 'wrong-run-catalog',
      items: [
        {volume: 'compendium', owner: 'bindery', key: 201, kind: 'chapter', digest: fingerprint(SOUTH_BODY)},
        {volume: 'compendium', owner: 'bindery', key: 202, kind: 'caption', digest: fingerprint(SOUTH_CAPTION)},
        {volume: 'cross-images', owner: 'image-vault', key: 702, kind: 'media', digest: fingerprint(SOUTH_FILM)},
      ],
    },
    receivedCorrupt: {
      revision: DISPATCH_REVISION, label: 'damaged-catalog',
      items: [
        expectedSouth.items[0], expectedSouth.items[1],
        {volume: 'cross-images', owner: 'image-vault', key: 702, kind: 'media',
          digest: fingerprint(SOUTH_FILM), state: 'damaged'},
      ],
    },
  };

  return {
    edition, parcels,
    groupBytes: parcels.reduce((sum, parcel) => sum + parcel.bytes.length, 0),
    northRequest, southRequest, northCompleteRequest, southCompleteRequest,
    expectedCatalogs: {
      north: [
        link('compendium', 101, 'chapter', NORTH_BODY, 'required'),
        link('compendium', 102, 'caption', NORTH_CAPTION, 'reference'),
        link('cross-images', 701, 'media', NORTH_FILM, 'required'),
      ],
      south: [
        link('compendium', 201, 'chapter', SOUTH_BODY, 'required'),
        link('compendium', 202, 'caption', SOUTH_CAPTION, 'reference'),
        link('cross-images', 702, 'media', SOUTH_FILM, 'required'),
      ],
    },
    variants: {makeup, wrongEdition, corrupt, scopeLeak},
    catalogFiles,
  };
}
