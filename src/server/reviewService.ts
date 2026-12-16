import { compareRules, evaluateRule } from '../domain/compare';
import { parseJiraDescription } from '../domain/parse';
import {
  computeDirectionCoverage,
  computeRuleDigest,
  evaluateRuleReview,
  RuleReviewView,
  sanitizeEvidenceRef,
  snapshotToParsedRule,
  StoredRuleRevision,
  toStoredRuleSnapshot,
  validateExampleObservation
} from '../domain/review';
import {
  MAX_EXAMPLES_PER_RULE,
  ParsedRule,
  ParseIssue,
  ParseResult,
  RuleExample
} from '../domain/types';
import {
  advanceGeneration,
  buildScopeKey,
  ensureRuleRegistered,
  getCurrentGeneration,
  getLatestRuleRevision,
  listRegisteredRuleIds,
  writeNextRuleRevision
} from './kvsStore';
import { CapacityExceededError, JiraPort, KvsPort, TrustedContext } from './ports';

export const STALE_REVIEW_MESSAGE = 'Changed while you were reviewing. Reload this rule.';

export const RETENTION_NOTICE =
  'Day Eight stores only minimal rule snapshots, semantic fingerprints, revision numbers, short evidence IDs, server timestamps, and your opaque Atlassian account ID in Forge-hosted storage scoped to this installation, environment, and numeric Jira issue ID. Anyone with Jira permission to view this issue can view its saved review evidence. Clearing test data advances the generation counter and invalidates older forms.';

export interface IssueReviewStateResponse {
  status:
    | 'ok'
    | 'no_context'
    | 'consent_required'
    | 'no_access'
    | 'throttled'
    | 'network_error';
  issueKey?: string;
  issueId?: string;
  canEdit?: boolean;
  generation?: number;
  updated?: string | null;
  lastReadAt?: string;
  hasSection?: boolean;
  parseStatus?: ParseResult['status'];
  parseIssues?: ParseIssue[];
  rules?: RuleReviewView[];
  retentionNotice?: string;
  message?: string;
  retryAfter?: string | null;
  httpStatus?: number;
}

export interface MutationResult {
  status:
    | 'ok'
    | 'idempotent'
    | 'stale_conflict'
    | 'denied'
    | 'validation_error'
    | 'unavailable'
    | 'capacity_exceeded';
  code?: string;
  message: string;
  generation?: number;
  ruleView?: RuleReviewView;
}

export interface RecordBaselineInput {
  ruleId: string;
  expectedGeneration: number;
  expectedRevision: number;
  viewedDigest: string;
  operationId: string;
  evidenceRef: string;
  observations: Array<{
    input: number;
    observedResult: boolean;
    synthetic?: boolean;
  }>;
}

export interface RecordCheckInput {
  ruleId: string;
  expectedGeneration: number;
  expectedRevision: number;
  viewedDigest: string;
  operationId: string;
  input: number;
  observedResult: boolean;
  evidenceRef: string;
  synthetic?: boolean;
}

export interface RebaselineRuleInput {
  ruleId: string;
  expectedGeneration: number;
  expectedRevision: number;
  viewedDigest: string;
  operationId: string;
  evidenceRef: string;
}

export interface ClearIssueReviewsInput {
  expectedGeneration: number;
  operationId: string;
  confirmClear: boolean;
}

function validateOperationId(operationId: string): string {
  if (typeof operationId !== 'string') {
    throw new Error('operationId is required.');
  }
  const trimmed = operationId.trim();
  if (!trimmed || trimmed.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new Error('Invalid operationId format.');
  }
  return trimmed;
}

function requireValidContext(ctx: TrustedContext | null): ctx is TrustedContext {
  return Boolean(
    ctx &&
      ctx.installationId &&
      ctx.environment &&
      ctx.accountId &&
      ctx.issueId &&
      ctx.issueKey
  );
}

async function loadRuleViewsForIssue(
  kvs: KvsPort,
  scope: string,
  generation: number,
  parsed: ParseResult
): Promise<RuleReviewView[]> {
  const registeredIds = await listRegisteredRuleIds(kvs, scope, generation);
  const currentById = new Map<string, ParsedRule>();

  if (parsed.status === 'ok') {
    for (const rule of parsed.rules) {
      currentById.set(rule.id, rule);
    }
  }

  const allRuleIds = new Set<string>([
    ...Array.from(currentById.keys()),
    ...registeredIds
  ]);

  const views: RuleReviewView[] = [];
  for (const ruleId of allRuleIds) {
    const currentRule = currentById.get(ruleId) ?? null;
    const storedRevision = await getLatestRuleRevision(kvs, scope, generation, ruleId);
    if (!currentRule && !storedRevision) {
      continue;
    }
    if (parsed.status !== 'ok' && storedRevision) {
      views.push(evaluateRuleReview(null, storedRevision, { unavailable: true }));
    } else {
      views.push(evaluateRuleReview(currentRule, storedRevision));
    }
  }

  return views;
}

export async function loadIssueReviewState(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  nowIso: string = new Date().toISOString()
): Promise<IssueReviewStateResponse> {
  if (!requireValidContext(ctx)) {
    return {
      status: 'no_context',
      message: 'Jira issue context is unavailable in this request.'
    };
  }

  // C1: Fresh user-scoped Jira read BEFORE reading any stored KVS results.
  const jiraRead = await jira.readIssue(ctx.issueId);
  if (jiraRead.status !== 'ok') {
    return {
      status: jiraRead.status,
      issueKey: ctx.issueKey,
      message: jiraRead.message,
      retryAfter: jiraRead.retryAfter ?? null,
      httpStatus: jiraRead.httpStatus
    };
  }

  // C1: Fail closed on edit permission check; read-only users can inspect authorized evidence.
  const perm = await jira.checkEditPermission(ctx.issueId);
  const canEdit = perm.status === 'ok' ? perm.canEdit : false;

  const scope = buildScopeKey(ctx.installationId, ctx.environment, ctx.issueId);
  const generation = await getCurrentGeneration(kvs, scope);

  const parsed: ParseResult = jiraRead.description
    ? parseJiraDescription(jiraRead.description)
    : {
        status: 'empty',
        hasSection: false,
        rules: [],
        issues: [],
        rawLines: []
      };

  const rules = await loadRuleViewsForIssue(kvs, scope, generation, parsed);

  return {
    status: 'ok',
    issueKey: ctx.issueKey,
    issueId: ctx.issueId,
    canEdit,
    generation,
    updated: jiraRead.updated,
    lastReadAt: nowIso,
    hasSection: parsed.hasSection,
    parseStatus: parsed.status,
    parseIssues: parsed.issues,
    rules,
    retentionNotice: RETENTION_NOTICE
  };
}

async function preflightMutation(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  ruleId: string,
  expectedGeneration: number,
  expectedRevision: number,
  viewedDigest: string,
  operationId: string
): Promise<
  | {
      ok: true;
      scope: string;
      generation: number;
      currentRule: ParsedRule;
      jiraUpdated: string | null;
      storedRevision: StoredRuleRevision | null;
    }
  | { ok: 'idempotent'; record: StoredRuleRevision }
  | { ok: false; result: MutationResult }
> {
  if (!requireValidContext(ctx)) {
    return {
      ok: false,
      result: {
        status: 'denied',
        code: 'NO_CONTEXT',
        message: 'Jira issue context is unavailable in this request.'
      }
    };
  }

  const jiraRead = await jira.readIssue(ctx.issueId);
  if (jiraRead.status !== 'ok') {
    return {
      ok: false,
      result: {
        status: 'denied',
        code: jiraRead.status.toUpperCase(),
        message: jiraRead.message
      }
    };
  }

  const perm = await jira.checkEditPermission(ctx.issueId);
  if (perm.status !== 'ok' || !perm.canEdit) {
    return {
      ok: false,
      result: {
        status: 'denied',
        code: 'EDIT_DENIED',
        message: 'You do not have permission to save review decisions on this issue.'
      }
    };
  }

  const scope = buildScopeKey(ctx.installationId, ctx.environment, ctx.issueId);
  const currentGeneration = await getCurrentGeneration(kvs, scope);
  if (currentGeneration !== expectedGeneration) {
    return {
      ok: false,
      result: {
        status: 'stale_conflict',
        code: 'GENERATION_CHANGED',
        generation: currentGeneration,
        message: STALE_REVIEW_MESSAGE
      }
    };
  }

  const parsed = jiraRead.description ? parseJiraDescription(jiraRead.description) : null;
  if (!parsed || parsed.status !== 'ok') {
    return {
      ok: false,
      result: {
        status: 'stale_conflict',
        code: 'INVALID_SECTION',
        generation: currentGeneration,
        message: STALE_REVIEW_MESSAGE
      }
    };
  }

  const currentRule = parsed.rules.find((r) => r.id === ruleId) ?? null;
  if (!currentRule) {
    return {
      ok: false,
      result: {
        status: 'stale_conflict',
        code: 'RULE_REMOVED',
        generation: currentGeneration,
        message: STALE_REVIEW_MESSAGE
      }
    };
  }

  const currentDigest = computeRuleDigest(currentRule);
  if (currentDigest !== viewedDigest) {
    return {
      ok: false,
      result: {
        status: 'stale_conflict',
        code: 'RULE_CHANGED',
        generation: currentGeneration,
        message: STALE_REVIEW_MESSAGE
      }
    };
  }

  const storedRevision = await getLatestRuleRevision(kvs, scope, currentGeneration, ruleId);
  const actualRevision = storedRevision?.revision ?? 0;
  if (
    actualRevision === expectedRevision + 1 &&
    storedRevision?.operationId === operationId
  ) {
    return { ok: 'idempotent', record: storedRevision };
  }
  if (actualRevision !== expectedRevision) {
    return {
      ok: false,
      result: {
        status: 'stale_conflict',
        code: 'REVISION_MISMATCH',
        generation: currentGeneration,
        message: STALE_REVIEW_MESSAGE
      }
    };
  }

  return {
    ok: true,
    scope,
    generation: currentGeneration,
    currentRule,
    jiraUpdated: jiraRead.updated,
    storedRevision
  };
}

async function reconcileAfterWrite(
  ctx: TrustedContext,
  jira: JiraPort,
  savedRecord: StoredRuleRevision
): Promise<RuleReviewView> {
  const postRead = await jira.readIssue(ctx.issueId);
  if (postRead.status !== 'ok' || !postRead.description) {
    return evaluateRuleReview(null, { ...savedRecord, unconfirmed: true }, { unavailable: true });
  }
  const postParsed = parseJiraDescription(postRead.description);
  if (postParsed.status !== 'ok') {
    return evaluateRuleReview(null, { ...savedRecord, unconfirmed: true }, { unavailable: true });
  }
  const postRule = postParsed.rules.find((r) => r.id === savedRecord.ruleId) ?? null;
  return evaluateRuleReview(postRule, savedRecord);
}

export async function recordBaseline(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  input: RecordBaselineInput,
  nowIso: string = new Date().toISOString()
): Promise<MutationResult> {
  let cleanOpId: string;
  let cleanRef: string;
  try {
    cleanOpId = validateOperationId(input.operationId);
    cleanRef = sanitizeEvidenceRef(input.evidenceRef);
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid input.'
    };
  }

  if (!Array.isArray(input.observations) || input.observations.length === 0) {
    return {
      status: 'validation_error',
      message: 'At least one explicit matching observation is required to record a baseline.'
    };
  }

  if (input.observations.length > MAX_EXAMPLES_PER_RULE) {
    return {
      status: 'validation_error',
      message: `At most ${MAX_EXAMPLES_PER_RULE} examples may be recorded per rule.`
    };
  }

  const pre = await preflightMutation(
    ctx,
    jira,
    kvs,
    input.ruleId,
    input.expectedGeneration,
    input.expectedRevision,
    input.viewedDigest,
    cleanOpId
  );
  if (pre.ok === 'idempotent') {
    const reconciled = await reconcileAfterWrite(ctx!, jira, pre.record);
    return {
      status: 'idempotent',
      generation: pre.record.generation,
      message: 'Baseline already recorded for this operation.',
      ruleView: reconciled
    };
  }
  if (!pre.ok) {
    return pre.result;
  }

  if (pre.storedRevision !== null) {
    return {
      status: 'stale_conflict',
      code: 'BASELINE_EXISTS',
      generation: pre.generation,
      message: STALE_REVIEW_MESSAGE
    };
  }

  const nextRevision = 1;
  const examples: RuleExample[] = [];
  try {
    for (let i = 0; i < input.observations.length; i += 1) {
      const obs = input.observations[i];
      const expected = evaluateRule(pre.currentRule, obs.input);
      if (obs.observedResult !== expected) {
        return {
          status: 'validation_error',
          message: `Observation at ${obs.input} (${obs.observedResult}) does not match rule expectation (${expected}).`
        };
      }
      examples.push(
        validateExampleObservation(
          pre.currentRule,
          obs.input,
          obs.observedResult,
          cleanRef,
          nowIso,
          `g${pre.generation}:r${nextRevision}`,
          `ex-${nextRevision}-${i + 1}`,
          Boolean(obs.synthetic)
        )
      );
    }
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid observation.'
    };
  }

  const record: StoredRuleRevision = {
    ruleId: pre.currentRule.id,
    generation: pre.generation,
    revision: nextRevision,
    operationId: cleanOpId,
    rule: toStoredRuleSnapshot(pre.currentRule),
    previousRule: null,
    examples,
    candidateChecks: [],
    evidenceRef: cleanRef,
    reviewedBy: ctx!.accountId,
    reviewedAt: nowIso,
    jiraUpdatedAt: pre.jiraUpdated
  };

  try {
    await ensureRuleRegistered(kvs, pre.scope, pre.generation, pre.currentRule.id);
    const writeRes = await writeNextRuleRevision(
      kvs,
      pre.scope,
      pre.generation,
      pre.currentRule.id,
      input.expectedRevision,
      record
    );

    if (writeRes.status === 'conflict') {
      return {
        status: 'stale_conflict',
        code: 'CONCURRENT_WRITE',
        generation: pre.generation,
        message: STALE_REVIEW_MESSAGE
      };
    }

    const reconciled = await reconcileAfterWrite(ctx!, jira, writeRes.record);
    return {
      status: writeRes.status === 'idempotent' ? 'idempotent' : 'ok',
      generation: pre.generation,
      message:
        writeRes.status === 'idempotent'
          ? 'Baseline already recorded for this operation.'
          : 'Baseline recorded.',
      ruleView: reconciled
    };
  } catch (err) {
    if (err instanceof CapacityExceededError) {
      return { status: 'capacity_exceeded', message: err.message };
    }
    throw err;
  }
}

export async function recordCheck(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  input: RecordCheckInput,
  nowIso: string = new Date().toISOString()
): Promise<MutationResult> {
  let cleanOpId: string;
  let cleanRef: string;
  try {
    cleanOpId = validateOperationId(input.operationId);
    cleanRef = sanitizeEvidenceRef(input.evidenceRef);
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid input.'
    };
  }

  if (typeof input.observedResult !== 'boolean') {
    return {
      status: 'validation_error',
      message: 'Explicit boolean observedResult is required.'
    };
  }

  const pre = await preflightMutation(
    ctx,
    jira,
    kvs,
    input.ruleId,
    input.expectedGeneration,
    input.expectedRevision,
    input.viewedDigest,
    cleanOpId
  );
  if (pre.ok === 'idempotent') {
    const reconciled = await reconcileAfterWrite(ctx!, jira, pre.record);
    return {
      status: 'idempotent',
      generation: pre.record.generation,
      message: 'Check observation already recorded for this operation.',
      ruleView: reconciled
    };
  }
  if (!pre.ok) {
    return pre.result;
  }

  if (!pre.storedRevision) {
    return {
      status: 'validation_error',
      message: 'Cannot record a check before an initial baseline exists.'
    };
  }

  const nextRevision = pre.storedRevision.revision + 1;
  let checkEntry: RuleExample;
  try {
    checkEntry = validateExampleObservation(
      pre.currentRule,
      input.input,
      input.observedResult,
      cleanRef,
      nowIso,
      `g${pre.generation}:r${nextRevision}`,
      `chk-${nextRevision}`,
      Boolean(input.synthetic)
    );
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid check observation.'
    };
  }

  const updatedChecks = [...pre.storedRevision.candidateChecks, checkEntry].slice(
    -MAX_EXAMPLES_PER_RULE
  );

  // C4: Preserve the baseline rule until explicit re-baseline; mismatches remain open with visible evidence.
  const record: StoredRuleRevision = {
    ...pre.storedRevision,
    revision: nextRevision,
    operationId: cleanOpId,
    candidateChecks: updatedChecks,
    jiraUpdatedAt: pre.jiraUpdated
  };

  try {
    const writeRes = await writeNextRuleRevision(
      kvs,
      pre.scope,
      pre.generation,
      pre.currentRule.id,
      input.expectedRevision,
      record
    );

    if (writeRes.status === 'conflict') {
      return {
        status: 'stale_conflict',
        code: 'CONCURRENT_WRITE',
        generation: pre.generation,
        message: STALE_REVIEW_MESSAGE
      };
    }

    const reconciled = await reconcileAfterWrite(ctx!, jira, writeRes.record);
    const expected = evaluateRule(pre.currentRule, input.input);
    const matchesCurrent = input.observedResult === expected;

    return {
      status: writeRes.status === 'idempotent' ? 'idempotent' : 'ok',
      generation: pre.generation,
      message: matchesCurrent
        ? 'Check observation recorded.'
        : `Mismatch recorded at ${input.input}: observed ${input.observedResult}, current rule expects ${expected}.`,
      ruleView: reconciled
    };
  } catch (err) {
    if (err instanceof CapacityExceededError) {
      return { status: 'capacity_exceeded', message: err.message };
    }
    throw err;
  }
}

export async function rebaselineRule(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  input: RebaselineRuleInput,
  nowIso: string = new Date().toISOString()
): Promise<MutationResult> {
  let cleanOpId: string;
  let cleanRef: string;
  try {
    cleanOpId = validateOperationId(input.operationId);
    cleanRef = sanitizeEvidenceRef(input.evidenceRef);
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid input.'
    };
  }

  const pre = await preflightMutation(
    ctx,
    jira,
    kvs,
    input.ruleId,
    input.expectedGeneration,
    input.expectedRevision,
    input.viewedDigest,
    cleanOpId
  );
  if (pre.ok === 'idempotent') {
    const reconciled = await reconcileAfterWrite(ctx!, jira, pre.record);
    return {
      status: 'idempotent',
      generation: pre.record.generation,
      message: 'Rule baseline already updated for this operation.',
      ruleView: reconciled
    };
  }
  if (!pre.ok) {
    return pre.result;
  }

  if (!pre.storedRevision) {
    return {
      status: 'validation_error',
      message: 'No baseline exists to update.'
    };
  }

  const oldRule = snapshotToParsedRule(pre.storedRevision.rule);
  const comparison = compareRules(oldRule, pre.currentRule);

  if (comparison.status === 'changed') {
    const coverage = computeDirectionCoverage(
      pre.currentRule,
      comparison,
      pre.storedRevision.candidateChecks
    );
    if (coverage.hasMismatch) {
      return {
        status: 'validation_error',
        message: 'Cannot re-baseline while a recorded check mismatches the current rule.'
      };
    }
    if (!coverage.readyToRebaseline) {
      return {
        status: 'validation_error',
        message: `Missing fresh matching observation for direction(s): ${coverage.missingDirections.join(', ')}.`
      };
    }
  } else if (comparison.status === 'meaning_changed') {
    const hasMatchingCheck = pre.storedRevision.candidateChecks.some(
      (c) => c.ruleDigest === computeRuleDigest(pre.currentRule) &&
        c.observedResult !== null && c.observedResult === evaluateRule(pre.currentRule, c.input)
    );
    if (!hasMatchingCheck) {
      return {
        status: 'validation_error',
        message: 'Record at least one fresh matching observation before confirming a meaning change.'
      };
    }
  }

  const nextRevision = pre.storedRevision.revision + 1;
  const mergedExamples = [
    ...pre.storedRevision.examples,
    ...pre.storedRevision.candidateChecks.filter(
      (c) => c.ruleDigest === computeRuleDigest(pre.currentRule) &&
        c.observedResult !== null && c.observedResult === evaluateRule(pre.currentRule, c.input)
    )
  ].slice(-MAX_EXAMPLES_PER_RULE);

  const record: StoredRuleRevision = {
    ruleId: pre.currentRule.id,
    generation: pre.generation,
    revision: nextRevision,
    operationId: cleanOpId,
    rule: toStoredRuleSnapshot(pre.currentRule),
    previousRule: pre.storedRevision.rule,
    examples: mergedExamples,
    candidateChecks: [],
    evidenceRef: cleanRef,
    reviewedBy: ctx!.accountId,
    reviewedAt: nowIso,
    jiraUpdatedAt: pre.jiraUpdated
  };

  try {
    const writeRes = await writeNextRuleRevision(
      kvs,
      pre.scope,
      pre.generation,
      pre.currentRule.id,
      input.expectedRevision,
      record
    );

    if (writeRes.status === 'conflict') {
      return {
        status: 'stale_conflict',
        code: 'CONCURRENT_WRITE',
        generation: pre.generation,
        message: STALE_REVIEW_MESSAGE
      };
    }

    const reconciled = await reconcileAfterWrite(ctx!, jira, writeRes.record);
    return {
      status: writeRes.status === 'idempotent' ? 'idempotent' : 'ok',
      generation: pre.generation,
      message: 'Rule baseline updated.',
      ruleView: reconciled
    };
  } catch (err) {
    if (err instanceof CapacityExceededError) {
      return { status: 'capacity_exceeded', message: err.message };
    }
    throw err;
  }
}

export async function clearIssueReviews(
  ctx: TrustedContext | null,
  jira: JiraPort,
  kvs: KvsPort,
  input: ClearIssueReviewsInput,
  nowIso: string = new Date().toISOString()
): Promise<MutationResult> {
  if (!input.confirmClear) {
    return {
      status: 'validation_error',
      message: 'Explicit confirmation is required to clear test review data.'
    };
  }

  let cleanOpId: string;
  try {
    cleanOpId = validateOperationId(input.operationId);
  } catch (err) {
    return {
      status: 'validation_error',
      message: err instanceof Error ? err.message : 'Invalid operationId.'
    };
  }

  if (!requireValidContext(ctx)) {
    return {
      status: 'denied',
      code: 'NO_CONTEXT',
      message: 'Jira issue context is unavailable in this request.'
    };
  }

  const jiraRead = await jira.readIssue(ctx.issueId);
  if (jiraRead.status !== 'ok') {
    return {
      status: 'denied',
      code: jiraRead.status.toUpperCase(),
      message: jiraRead.message
    };
  }

  const perm = await jira.checkEditPermission(ctx.issueId);
  if (perm.status !== 'ok' || !perm.canEdit) {
    return {
      status: 'denied',
      code: 'EDIT_DENIED',
      message: 'You do not have permission to clear review data on this issue.'
    };
  }

  const scope = buildScopeKey(ctx.installationId, ctx.environment, ctx.issueId);
  const currentGen = await getCurrentGeneration(kvs, scope);
  if (currentGen !== input.expectedGeneration) {
    return {
      status: 'stale_conflict',
      code: 'GENERATION_CHANGED',
      generation: currentGen,
      message: STALE_REVIEW_MESSAGE
    };
  }

  try {
    const adv = await advanceGeneration(
      kvs,
      scope,
      input.expectedGeneration,
      cleanOpId,
      ctx.accountId,
      nowIso
    );
    if (adv.status === 'conflict') {
      return {
        status: 'stale_conflict',
        code: 'CONCURRENT_CLEAR',
        generation: adv.generation,
        message: STALE_REVIEW_MESSAGE
      };
    }
    return {
      status: adv.status === 'idempotent' ? 'idempotent' : 'ok',
      generation: adv.generation,
      message: 'Review generation advanced; prior review forms are invalidated.'
    };
  } catch (err) {
    if (err instanceof CapacityExceededError) {
      return { status: 'capacity_exceeded', message: err.message };
    }
    throw err;
  }
}
