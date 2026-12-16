/**
 * Demonstration service (outside the Forge runtime).
 * Independent refund-eligibility implementations used to verify exported test vectors
 * without claiming access to a judge's production system.
 */

export type PolicyVersion = 'v1-7day' | 'v2-30day';

export function evaluateRefundPolicyV1(ageDays: number): boolean {
  if (!Number.isInteger(ageDays) || ageDays < 0) {
    return false;
  }
  return ageDays <= 7;
}

export function evaluateRefundPolicyV2(ageDays: number): boolean {
  if (!Number.isInteger(ageDays) || ageDays < 0) {
    return false;
  }
  return ageDays <= 30;
}

export function runDemonstrationPolicy(version: PolicyVersion, ageDays: number): boolean {
  return version === 'v1-7day'
    ? evaluateRefundPolicyV1(ageDays)
    : evaluateRefundPolicyV2(ageDays);
}
