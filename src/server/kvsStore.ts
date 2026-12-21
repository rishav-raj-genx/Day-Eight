import { createHash } from 'node:crypto';
import { StoredRuleRevision } from '../domain/review';
import { CapacityExceededError, KeyAlreadyExistsError, KvsPort } from './ports';

export const MAX_GENERATIONS = 32;
export const MAX_REVISIONS_PER_RULE = 64;
export const MAX_REGISTRY_SLOTS = 32;

export interface GenerationMarker {
  generation: number;
  operationId: string;
  clearedBy: string;
  clearedAt: string;
}

export interface RuleRegistryEntry {
  ruleId: string;
}

export function buildScopeKey(installationId: string, environment: string, issueId: string): string {
  const hash = createHash('sha256')
    .update(`${installationId}|${environment}|${issueId}`)
    .digest('hex')
    .slice(0, 24);
  return `d8:${hash}`;
}

function sanitizeRuleKeyPart(ruleId: string): string {
  return ruleId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
}

function genKey(scope: string, gen: number): string {
  return `${scope}:g:${gen}`;
}

function revKey(scope: string, gen: number, ruleId: string, rev: number): string {
  return `${scope}:g${gen}:r:${sanitizeRuleKeyPart(ruleId)}:v:${rev}`;
}

function regKey(scope: string, gen: number, slot: number): string {
  return `${scope}:g${gen}:reg:${slot}`;
}

/**
 * Finds the highest existing integer k in [start..max] for a contiguous 1-based sequence
 * using exponential search followed by binary refinement.
 */
async function findHighestContiguousIndex(
  existsAt: (index: number) => Promise<boolean>,
  start: number,
  max: number
): Promise<number> {
  if (max < start) {
    return start - 1;
  }
  const hasStart = await existsAt(start);
  if (!hasStart) {
    return start - 1;
  }

  let low = start;
  let step = 1;
  let high = Math.min(max, start + step);

  while (low < max) {
    const probe = Math.min(max, start + step);
    const ok = await existsAt(probe);
    if (!ok) {
      high = probe - 1;
      break;
    }
    low = probe;
    if (probe === max) {
      return max;
    }
    step *= 2;
    high = Math.min(max, start + step);
  }

  // Binary refinement in [low..high]
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const ok = await existsAt(mid);
    if (ok) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return low;
}

export async function getCurrentGeneration(kvs: KvsPort, scope: string): Promise<number> {
  const highestMarker = await findHighestContiguousIndex(
    async (gen) => (await kvs.get<GenerationMarker>(genKey(scope, gen))) !== undefined,
    2,
    MAX_GENERATIONS
  );
  return highestMarker >= 2 ? highestMarker : 1;
}

export async function advanceGeneration(
  kvs: KvsPort,
  scope: string,
  expectedGeneration: number,
  operationId: string,
  accountId: string,
  nowIso: string
): Promise<{ status: 'advanced' | 'idempotent' | 'conflict'; generation: number }> {
  const nextGen = expectedGeneration + 1;
  if (nextGen > MAX_GENERATIONS) {
    throw new CapacityExceededError(
      `Generation limit (${MAX_GENERATIONS}) reached for this issue.`
    );
  }

  const marker: GenerationMarker = {
    generation: nextGen,
    operationId,
    clearedBy: accountId,
    clearedAt: nowIso
  };

  try {
    await kvs.set(genKey(scope, nextGen), marker, { keyPolicy: 'FAIL_IF_EXISTS' });
    return { status: 'advanced', generation: nextGen };
  } catch (err) {
    if (err instanceof KeyAlreadyExistsError) {
      const existing = await kvs.get<GenerationMarker>(genKey(scope, nextGen));
      if (existing?.operationId === operationId) {
        return { status: 'idempotent', generation: nextGen };
      }
      return { status: 'conflict', generation: await getCurrentGeneration(kvs, scope) };
    }
    throw err;
  }
}

export async function getLatestRuleRevision(
  kvs: KvsPort,
  scope: string,
  generation: number,
  ruleId: string
): Promise<StoredRuleRevision | null> {
  const latestRev = await findHighestContiguousIndex(
    async (rev) =>
      (await kvs.get<StoredRuleRevision>(revKey(scope, generation, ruleId, rev))) !== undefined,
    1,
    MAX_REVISIONS_PER_RULE
  );
  if (latestRev < 1) {
    return null;
  }
  return (await kvs.get<StoredRuleRevision>(revKey(scope, generation, ruleId, latestRev))) ?? null;
}

export async function writeNextRuleRevision(
  kvs: KvsPort,
  scope: string,
  generation: number,
  ruleId: string,
  expectedRevision: number,
  record: StoredRuleRevision
): Promise<
  | { status: 'written'; record: StoredRuleRevision }
  | { status: 'idempotent'; record: StoredRuleRevision }
  | { status: 'conflict'; existing: StoredRuleRevision | null }
> {
  const nextRev = expectedRevision + 1;
  if (nextRev > MAX_REVISIONS_PER_RULE) {
    throw new CapacityExceededError(
      `Review revision limit (${MAX_REVISIONS_PER_RULE}) reached for rule ${ruleId} in this generation. Clear synthetic review data to start a fresh generation.`
    );
  }

  const key = revKey(scope, generation, ruleId, nextRev);
  try {
    await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
    return { status: 'written', record };
  } catch (err) {
    if (err instanceof KeyAlreadyExistsError) {
      const existing = await kvs.get<StoredRuleRevision>(key);
      if (existing?.operationId === record.operationId) {
        return { status: 'idempotent', record: existing };
      }
      return { status: 'conflict', existing: existing ?? null };
    }
    throw err;
  }
}

async function readRegistrySlots(
  kvs: KvsPort,
  scope: string,
  generation: number
): Promise<Array<RuleRegistryEntry | undefined>> {
  const highestSlot = await findHighestContiguousIndex(
    async (slot) =>
      (await kvs.get<RuleRegistryEntry>(regKey(scope, generation, slot))) !== undefined,
    1,
    MAX_REGISTRY_SLOTS
  );
  if (highestSlot < 1) {
    return [];
  }

  return Promise.all(
    Array.from({ length: highestSlot }, (_, idx) =>
      kvs.get<RuleRegistryEntry>(regKey(scope, generation, idx + 1))
    )
  );
}

export async function listRegisteredRuleIds(
  kvs: KvsPort,
  scope: string,
  generation: number
): Promise<string[]> {
  const entries = await readRegistrySlots(kvs, scope, generation);
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry?.ruleId) {
      ids.add(entry.ruleId);
    }
  }
  return Array.from(ids);
}

export async function ensureRuleRegistered(
  kvs: KvsPort,
  scope: string,
  generation: number,
  ruleId: string
): Promise<void> {
  // Derive the next physical slot from the same snapshot we checked for this ID.
  // Older generations may contain duplicate IDs, so a unique ID count is unsafe.
  const slots = await readRegistrySlots(kvs, scope, generation);
  if (slots.some(entry => entry?.ruleId === ruleId)) {
    return;
  }

  for (let slot = slots.length + 1; slot <= MAX_REGISTRY_SLOTS; slot += 1) {
    const key = regKey(scope, generation, slot);
    try {
      await kvs.set(key, { ruleId }, { keyPolicy: 'FAIL_IF_EXISTS' });
      return;
    } catch (err) {
      if (!(err instanceof KeyAlreadyExistsError)) {
        throw err;
      }
      // Another writer claimed this immutable slot. Reuse it for the same rule
      // or compete for the next slot only after verifying the winner.
      const winner = await kvs.get<RuleRegistryEntry>(key);
      if (!winner?.ruleId) {
        throw err;
      }
      if (winner.ruleId === ruleId) {
        return;
      }
    }
  }

  // Without a registry entry a saved review would disappear on rule removal.
  throw new CapacityExceededError(
    `All ${MAX_REGISTRY_SLOTS} rule registration slots for this issue are in use. Use a new issue for additional rules.`
  );
}
