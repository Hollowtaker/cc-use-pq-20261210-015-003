import { verifyProof } from './guide-proof.js';
import { SMALL_MARK, verifySmallParcel, type SmallParcelReport } from '../dispatch/small-parcel.js';

/**
 * 凭据自动识别：
 * - GPR1 是已经发行的旧版整包凭据（内嵌全部来件原字节），继续按原格式复算；
 * - GSP1 是新版按入口裁剪的小件，只凭小件自身复核。
 */
export type OpenedCredential =
  | {format: 'GPR1'; id: string; claims: ReturnType<typeof verifyProof>['claims']; guide: ReturnType<typeof verifyProof>['guide']}
  | {format: 'GSP1'; report: SmallParcelReport};

export function openCredential(bytes: Buffer): OpenedCredential {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) {
    throw new RangeError('凭据字节无效');
  }
  if (bytes.subarray(0, 4).equals(SMALL_MARK)) {
    return {format: 'GSP1', report: verifySmallParcel(bytes)};
  }
  const proof = verifyProof(bytes);
  return {format: 'GPR1', id: proof.id, claims: proof.claims, guide: proof.guide};
}
