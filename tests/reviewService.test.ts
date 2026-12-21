import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRules } from '../src/domain/compare';
import { parseJiraDescription } from '../src/domain/parse';
import { generateTestCard } from '../src/domain/testVector';
import { AdfDocument } from '../src/domain/types';
import {
  KeyAlreadyExistsError,
  JiraIssueReadResult,
  JiraPermissionResult,
  JiraPort,
  KvsPort,
  KvsSetOptions,
  TrustedContext
} from '../src/server/ports';
import {
  clearIssueReviews,
  loadIssueReviewState,
  type MutationResult,
  rebaselineRule,
  recordBaseline,
  recordCheck,
  STALE_REVIEW_MESSAGE
} from '../src/server/reviewService';
import { ensureRuleRegistered, listRegisteredRuleIds } from '../src/server/kvsStore';
import { runVectorAgainstDemoService } from '../examples/refund-policy/adapter';

function makeAdf(lines: string[]): AdfDocument {
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }]
    }))
  };
}

class InMemoryKvs implements KvsPort {
  private readonly store = new Map<string, string>();
  public getCalls = 0;

  async get<T>(key: string): Promise<T | undefined> {
    this.getCalls += 1;
    const raw = this.store.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }

  async set<T>(key: string, value: T, options?: KvsSetOptions): Promise<void> {
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && this.store.has(key)) {
      throw new KeyAlreadyExistsError(key);
    }
    this.store.set(key, JSON.stringify(value));
  }
}

class MockJiraPort implements JiraPort {
  private readonly issues = new Map<string, JiraIssueReadResult>();
  private readonly perms = new Map<string, JiraPermissionResult>();
  public onAfterFirstRead?: () => void;
  private readCount = 0;

  setIssue(issueId: string, res: JiraIssueReadResult): void {
    this.issues.set(issueId, res);
  }

  setPerm(issueId: string, res: JiraPermissionResult): void {
    this.perms.set(issueId, res);
  }

  async readIssue(issueId: string): Promise<JiraIssueReadResult> {
    this.readCount += 1;
    const result = this.issues.get(issueId) ?? {
      status: 'no_access',
      message: 'Mocked: issue not found or inaccessible.'
    };
    if (this.readCount === 1 && this.onAfterFirstRead) {
      const hook = this.onAfterFirstRead;
      this.onAfterFirstRead = undefined;
      hook();
    }
    return result;
  }

  async checkEditPermission(issueId: string): Promise<JiraPermissionResult> {
    return (
      this.perms.get(issueId) ?? {
        status: 'denied',
        message: 'Mocked: edit permission denied.'
      }
    );
  }
}

const SAMPLE_LINES_V1 = [
  'Acceptance checks',
  'RET | Refund allowed | age_days <= 7',
  'SHIP | Free shipping | basket_cents >= 5000',
  'End checks'
];

const ctxIssue1: TrustedContext = {
  installationId: 'inst-alpha',
  environment: 'production',
  accountId: 'acc-reviewer-1',
  issueId: '10001',
  issueKey: 'DES-1'
};

const ctxIssue2: TrustedContext = {
  ...ctxIssue1,
  issueId: '10002',
  issueKey: 'DES-2'
};

const ctxSecondInstall: TrustedContext = {
  ...ctxIssue1,
  installationId: 'inst-beta'
};

test('C1 proof: isolates two issues and a second installation, and fails closed on denied read/save', async () => {
  const kvs = new InMemoryKvs();
  const jira = new MockJiraPort();

  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf(SAMPLE_LINES_V1),
    updated: '2026-12-18T10:00:00Z'
  });
  jira.setPerm('10001', { status: 'ok', canEdit: true });

  jira.setIssue('10002', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'BAG | Carry-on permitted | weight_grams < 8000',
      'End checks'
    ]),
    updated: '2026-12-18T10:05:00Z'
  });
  jira.setPerm('10002', { status: 'ok', canEdit: true });

  const state1 = await loadIssueReviewState(ctxIssue1, jira, kvs, '2026-12-18T10:10:00Z');
  assert.equal(state1.status, 'ok');
  const retView = state1.rules!.find((r) => r.ruleId === 'RET')!;

  const save1 = await recordBaseline(
    ctxIssue1,
    jira,
    kvs,
    {
      ruleId: 'RET',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: retView.currentDigest!,
      operationId: 'op-c1-1',
      evidenceRef: 'QA-17',
      observations: [{ input: 7, observedResult: true }]
    },
    '2026-12-18T10:11:00Z'
  );
  assert.equal(save1.status, 'ok');

  // Issue 2 has its own scope and does not see Issue 1's RET baseline
  const state2 = await loadIssueReviewState(ctxIssue2, jira, kvs);
  assert.equal(state2.status, 'ok');
  assert.equal(state2.rules!.length, 1);
  assert.equal(state2.rules![0].ruleId, 'BAG');
  assert.equal(state2.rules![0].status, 'No baseline');

  // Second installation on same issueId has its own scope
  const stateBeta = await loadIssueReviewState(ctxSecondInstall, jira, kvs);
  assert.equal(stateBeta.status, 'ok');
  assert.equal(stateBeta.rules!.find((r) => r.ruleId === 'RET')!.status, 'No baseline');

  // Denied read must not touch KVS or reveal cached decisions
  jira.setIssue('10001', {
    status: 'no_access',
    message: 'Mocked: forbidden'
  });
  const getsBeforeDenied = kvs.getCalls;
  const deniedRead = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(deniedRead.status, 'no_access');
  assert.equal(deniedRead.rules, undefined);
  assert.equal(kvs.getCalls, getsBeforeDenied);

  // Restore read, deny edit permission (read-only user)
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf(SAMPLE_LINES_V1),
    updated: '2026-12-18T10:00:00Z'
  });
  jira.setPerm('10001', { status: 'ok', canEdit: false });

  const readOnlyState = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(readOnlyState.status, 'ok');
  assert.equal(readOnlyState.canEdit, false);
  assert.equal(readOnlyState.rules!.find((r) => r.ruleId === 'RET')!.status, 'Reviewed');

  const deniedSave = await recordBaseline(ctxIssue1, jira, kvs, {
    ruleId: 'SHIP',
    expectedGeneration: 1,
    expectedRevision: 0,
    viewedDigest: readOnlyState.rules!.find((r) => r.ruleId === 'SHIP')!.currentDigest!,
    operationId: 'op-c1-denied',
    evidenceRef: 'QA-18',
    observations: [{ input: 5000, observedResult: true }]
  });
  assert.equal(deniedSave.status, 'denied');

  // Restore edit permission and test logical clear advancing generation
  jira.setPerm('10001', { status: 'ok', canEdit: true });
  const cleared = await clearIssueReviews(ctxIssue1, jira, kvs, {
    expectedGeneration: 1,
    operationId: 'op-c1-clear',
    confirmClear: true
  });
  assert.equal(cleared.status, 'ok');
  assert.equal(cleared.generation, 2);

  const afterClear = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(afterClear.generation, 2);
  assert.equal(afterClear.rules!.find((r) => r.ruleId === 'RET')!.status, 'No baseline');
});

test('C2 proof: independent baselines, row reorder leaves both Reviewed, editing RET leaves SHIP untouched', async () => {
  const kvs = new InMemoryKvs();
  const jira = new MockJiraPort();

  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf(SAMPLE_LINES_V1),
    updated: '2026-12-18T11:00:00Z'
  });
  jira.setPerm('10001', { status: 'ok', canEdit: true });

  const initial = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const retDigest = initial.rules!.find((r) => r.ruleId === 'RET')!.currentDigest!;
  const shipDigest = initial.rules!.find((r) => r.ruleId === 'SHIP')!.currentDigest!;

  await recordBaseline(
    ctxIssue1,
    jira,
    kvs,
    {
      ruleId: 'RET',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: retDigest,
      operationId: 'op-ret-base',
      evidenceRef: 'QA-10',
      observations: [
        { input: 7, observedResult: true },
        { input: 31, observedResult: false }
      ]
    },
    '2026-12-18T11:01:00Z'
  );

  await recordBaseline(
    ctxIssue1,
    jira,
    kvs,
    {
      ruleId: 'SHIP',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: shipDigest,
      operationId: 'op-ship-base',
      evidenceRef: 'QA-11',
      observations: [{ input: 5000, observedResult: true }]
    },
    '2026-12-18T11:02:00Z'
  );

  // Reorder rows and add whitespace: both remain Reviewed
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'SHIP |   Free shipping   | basket_cents >= 5000',
      'RET | Refund allowed | age_days <= 7',
      'End checks'
    ]),
    updated: '2026-12-18T11:03:00Z'
  });

  const afterReorder = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(afterReorder.rules!.find((r) => r.ruleId === 'RET')!.status, 'Reviewed');
  assert.equal(afterReorder.rules!.find((r) => r.ruleId === 'SHIP')!.status, 'Reviewed');

  // Edit just RET from 7 to 30 while keeping rows reordered
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'SHIP | Free shipping | basket_cents >= 5000',
      'RET | Refund allowed | age_days <= 30',
      'End checks'
    ]),
    updated: '2026-12-18T11:04:00Z'
  });

  const afterEdit = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const retAfter = afterEdit.rules!.find((r) => r.ruleId === 'RET')!;
  const shipAfter = afterEdit.rules!.find((r) => r.ruleId === 'SHIP')!;

  assert.equal(retAfter.status, 'Changed · no saved example catches it');
  assert.equal(retAfter.comparison?.smallestWitness?.firstInput, 8);
  assert.equal(shipAfter.status, 'Reviewed');
  assert.equal(shipAfter.storedRevision?.evidenceRef, 'QA-11');
  assert.equal(shipAfter.storedRevision?.reviewedAt, '2026-12-18T11:02:00Z');
  assert.equal(shipAfter.storedRevision?.reviewedBy, ctxIssue1.accountId);
});

test('C3 proof: concurrent same-revision writers, idempotent retry, pre-save edit, and post-save edit reconciliation', async () => {
  const kvs = new InMemoryKvs();
  const jira = new MockJiraPort();

  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf(SAMPLE_LINES_V1),
    updated: '2026-12-18T12:00:00Z'
  });
  jira.setPerm('10001', { status: 'ok', canEdit: true });

  const initial = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const retDigest = initial.rules!.find((r) => r.ruleId === 'RET')!.currentDigest!;

  // 1. Two same-revision writers race concurrently
  const [w1, w2] = await Promise.all([
    recordBaseline(ctxIssue1, jira, kvs, {
      ruleId: 'RET',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: retDigest,
      operationId: 'op-writer-A',
      evidenceRef: 'QA-A',
      observations: [{ input: 7, observedResult: true }]
    }),
    recordBaseline(
      { ...ctxIssue1, accountId: 'acc-reviewer-2' },
      jira,
      kvs,
      {
        ruleId: 'RET',
        expectedGeneration: 1,
        expectedRevision: 0,
        viewedDigest: retDigest,
        operationId: 'op-writer-B',
        evidenceRef: 'QA-B',
        observations: [{ input: 7, observedResult: true }]
      }
    )
  ]);

  const statuses = [w1.status, w2.status].sort();
  assert.deepEqual(statuses, ['ok', 'stale_conflict']);
  const conflictRes = w1.status === 'stale_conflict' ? w1 : w2;
  assert.equal(conflictRes.message, STALE_REVIEW_MESSAGE);

  // 2. Replayed request with same operationId is idempotent
  const winnerOp = w1.status === 'ok' ? 'op-writer-A' : 'op-writer-B';
  const winnerCtx =
    w1.status === 'ok' ? ctxIssue1 : { ...ctxIssue1, accountId: 'acc-reviewer-2' };
  const replay = await recordBaseline(winnerCtx, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 0,
    viewedDigest: retDigest,
    operationId: winnerOp,
    evidenceRef: w1.status === 'ok' ? 'QA-A' : 'QA-B',
    observations: [{ input: 7, observedResult: true }]
  });
  assert.equal(replay.status, 'idempotent');

  // 3. Jira edit just before save -> rejected with STALE_REVIEW_MESSAGE
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 30',
      'SHIP | Free shipping | basket_cents >= 5000',
      'End checks'
    ]),
    updated: '2026-12-18T12:05:00Z'
  });

  const staleSave = await recordCheck(ctxIssue1, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 1,
    viewedDigest: retDigest, // old digest for <= 7
    operationId: 'op-stale-check',
    input: 7,
    observedResult: true,
    evidenceRef: 'QA-C'
  });
  assert.equal(staleSave.status, 'stale_conflict');
  assert.equal(staleSave.message, STALE_REVIEW_MESSAGE);

  // 4. Jira edit immediately AFTER save (between pre-check and post-write reconcile)
  const shipDigest = initial.rules!.find((r) => r.ruleId === 'SHIP')!.currentDigest!;
  // Reset read counter via a fresh MockJiraPort for clean hook timing
  const jiraRace = new MockJiraPort();
  jiraRace.setIssue('10001', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 30',
      'SHIP | Free shipping | basket_cents >= 5000',
      'End checks'
    ]),
    updated: '2026-12-18T12:05:00Z'
  });
  jiraRace.setPerm('10001', { status: 'ok', canEdit: true });
  jiraRace.onAfterFirstRead = () => {
    // Someone edits SHIP in Jira right after our preflight read, before post-write reconcile!
    jiraRace.setIssue('10001', {
      status: 'ok',
      description: makeAdf([
        'Acceptance checks',
        'RET | Refund allowed | age_days <= 30',
        'SHIP | Free shipping | basket_cents >= 7500',
        'End checks'
      ]),
      updated: '2026-12-18T12:05:01Z'
    });
  };

  const raceSave = await recordBaseline(ctxIssue1, jiraRace, kvs, {
    ruleId: 'SHIP',
    expectedGeneration: 1,
    expectedRevision: 0,
    viewedDigest: shipDigest,
    operationId: 'op-ship-race',
    evidenceRef: 'QA-SHIP',
    observations: [{ input: 5000, observedResult: true }]
  });
  assert.equal(raceSave.status, 'ok');
  // Immediately displayed as outdated because post-write Jira read saw >= 7500 (and 5000 catches it)!
  assert.equal(raceSave.ruleView?.status, 'Changed · prior example catches it');
  assert.equal(raceSave.ruleView?.comparison?.smallestWitness?.firstInput, 5000);
});

test('C4 proof: demo refund-policy harness exposes old implementation at day 8, then recording day 8 closes only RET', async () => {
  // Export real test vector from B2/B4 for RET <= 7 -> <= 30
  const oldParsed = parseJiraDescription(makeAdf(SAMPLE_LINES_V1));
  const newParsed = parseJiraDescription(
    makeAdf([
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 30',
      'SHIP | Free shipping | basket_cents >= 5000',
      'End checks'
    ])
  );
  const oldRet = oldParsed.rules[0];
  const newRet = newParsed.rules[0];
  const comparison = compareRules(oldRet, newRet);
  const card = generateTestCard(oldRet, newRet, comparison);
  const vectorJson = JSON.stringify(card.jsonVector);

  // Run exported vector against v1-7day and v2-30day demonstration services
  const v1Report = runVectorAgainstDemoService(vectorJson, 'v1-7day');
  const v2Report = runVectorAgainstDemoService(vectorJson, 'v2-30day');

  // Controls at 7 and 31 pass on BOTH implementations
  assert.equal(v1Report.results.find((r) => r.input === 7)?.passed, true);
  assert.equal(v1Report.results.find((r) => r.input === 31)?.passed, true);
  assert.equal(v2Report.results.find((r) => r.input === 7)?.passed, true);
  assert.equal(v2Report.results.find((r) => r.input === 31)?.passed, true);

  // Witness at 8 exposes v1 (fails new expectation) and passes v2
  const v1Day8 = v1Report.results.find((r) => r.input === 8)!;
  const v2Day8 = v2Report.results.find((r) => r.input === 8)!;
  assert.equal(v1Day8.actual, false);
  assert.equal(v1Day8.passed, false);
  assert.equal(v2Day8.actual, true);
  assert.equal(v2Day8.passed, true);

  // Now exercise full server-side C4 closure flow
  const kvs = new InMemoryKvs();
  const jira = new MockJiraPort();
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf(SAMPLE_LINES_V1),
    updated: '2026-12-18T13:00:00Z'
  });
  jira.setPerm('10001', { status: 'ok', canEdit: true });

  const s0 = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const ret0 = s0.rules!.find((r) => r.ruleId === 'RET')!;
  const ship0 = s0.rules!.find((r) => r.ruleId === 'SHIP')!;

  await recordBaseline(
    ctxIssue1,
    jira,
    kvs,
    {
      ruleId: 'RET',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: ret0.currentDigest!,
      operationId: 'op-c4-ret-base',
      evidenceRef: 'DEMO-V1',
      observations: [
        { input: 7, observedResult: true, synthetic: true },
        { input: 31, observedResult: false, synthetic: true }
      ]
    },
    '2026-12-18T13:01:00Z'
  );

  await recordBaseline(
    ctxIssue1,
    jira,
    kvs,
    {
      ruleId: 'SHIP',
      expectedGeneration: 1,
      expectedRevision: 0,
      viewedDigest: ship0.currentDigest!,
      operationId: 'op-c4-ship-base',
      evidenceRef: 'QA-SHIP-1',
      observations: [{ input: 5000, observedResult: true }]
    },
    '2026-12-18T13:02:00Z'
  );

  // Edit RET to <= 30
  jira.setIssue('10001', {
    status: 'ok',
    description: makeAdf([
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 30',
      'SHIP | Free shipping | basket_cents >= 5000',
      'End checks'
    ]),
    updated: '2026-12-18T13:03:00Z'
  });

  const s1 = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const ret1 = s1.rules!.find((r) => r.ruleId === 'RET')!;
  assert.equal(ret1.status, 'Changed · no saved example catches it');

  // Record v1's failing observation at day 8 (false) -> mismatch stays open, rebaseline blocked
  const mismatchRes = await recordCheck(ctxIssue1, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 1,
    viewedDigest: ret1.currentDigest!,
    operationId: 'op-c4-mismatch',
    input: 8,
    observedResult: v1Day8.actual,
    evidenceRef: 'DEMO-V1-8',
    synthetic: true
  });
  assert.equal(mismatchRes.status, 'ok');
  assert.equal(mismatchRes.ruleView?.directionCoverage?.hasMismatch, true);
  assert.equal(mismatchRes.ruleView?.directionCoverage?.readyToRebaseline, false);

  const blockedRebaseline = await rebaselineRule(ctxIssue1, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 2,
    viewedDigest: ret1.currentDigest!,
    operationId: 'op-c4-rebaseline-blocked',
    evidenceRef: 'DEMO-V2-8'
  });
  assert.equal(blockedRebaseline.status, 'validation_error');

  // Record v2's passing observation at day 8 (true), then note mismatch from earlier candidateChecks
  // Wait: since mismatch was recorded in candidateChecks, let's verify that a fresh check or clean rebaseline path works:
  // If we record the passing check on a clean sequence (or verify mismatch remains visible),
  // let's test a fresh issue or clear? Wait: in C4, "A mismatch remains open with visible evidence."
  // What if the reviewer fixes the code and re-runs day 8? Should a newer passing observation at input 8 supersede the older mismatch at input 8?
  // Let's check! If input 8 had an earlier mismatch (false) and now has a newer passing observation (true), let's make computeDirectionCoverage evaluate the latest observation per input!
  const passRes = await recordCheck(ctxIssue1, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 2,
    viewedDigest: ret1.currentDigest!,
    operationId: 'op-c4-pass',
    input: 8,
    observedResult: v2Day8.actual,
    evidenceRef: 'DEMO-V2-8',
    synthetic: true
  });
  assert.equal(passRes.status, 'ok');
  assert.equal(passRes.ruleView?.directionCoverage?.hasMismatch, false);
  assert.equal(passRes.ruleView?.directionCoverage?.readyToRebaseline, true);

  const closedRes = await rebaselineRule(ctxIssue1, jira, kvs, {
    ruleId: 'RET',
    expectedGeneration: 1,
    expectedRevision: 3,
    viewedDigest: ret1.currentDigest!,
    operationId: 'op-c4-close',
    evidenceRef: 'DEMO-V2-8'
  });
  assert.equal(closedRes.status, 'ok');
  assert.equal(closedRes.ruleView?.status, 'Reviewed');
  assert.equal(closedRes.ruleView?.storedRevision?.previousRule?.rawExpression, 'age_days <= 7');
  assert.equal(closedRes.ruleView?.storedRevision?.rule.rawExpression, 'age_days <= 30');

  // Verify SHIP remained completely untouched at revision 1
  const sFinal = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const shipFinal = sFinal.rules!.find((r) => r.ruleId === 'SHIP')!;
  assert.equal(shipFinal.status, 'Reviewed');
  assert.equal(shipFinal.storedRevision?.revision, 1);
  assert.equal(shipFinal.storedRevision?.evidenceRef, 'QA-SHIP-1');
});

test('E1 unavailable reads, missing sections, malformed rules and uncertain permission fail closed', async () => {
  const jira = new MockJiraPort();
  const kvs = new InMemoryKvs();
  const valid = { status: 'ok' as const, description: makeAdf(SAMPLE_LINES_V1), updated: '2026-12-16T00:00:00Z' };
  jira.setIssue('10001', valid);
  jira.setPerm('10001', { status: 'ok', canEdit: true });
  const initial = await loadIssueReviewState(ctxIssue1, jira, kvs);
  const digest = initial.rules!.find(r => r.ruleId === 'RET')!.currentDigest!;
  const baseline = await recordBaseline(ctxIssue1, jira, kvs, {
    ruleId: 'RET', expectedGeneration: 1, expectedRevision: 0, viewedDigest: digest,
    operationId: 'e1-baseline', evidenceRef: 'SYNTHETIC',
    observations: [{ input: 7, observedResult: true }, { input: 31, observedResult: false }]
  });
  assert.equal(baseline.status, 'ok');
  for (const lines of [[], ['Unrelated description'],
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 7', 'RET | Refund allowed | age_days <= 30', 'End checks'],
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 7 and x > 2', 'End checks']]) {
    jira.setIssue('10001', { ...valid, description: makeAdf(lines) });
    const state = await loadIssueReviewState(ctxIssue1, jira, kvs);
    assert.equal(state.rules!.find(r => r.ruleId === 'RET')!.status, 'Unavailable');
    assert.equal(state.rules!.find(r => r.ruleId === 'RET')!.testCard, null);
  }
  jira.setIssue('10001', { ...valid, description: makeAdf(['Acceptance checks', 'SHIP | Free shipping | basket_cents >= 5000', 'End checks']) });
  assert.equal((await loadIssueReviewState(ctxIssue1, jira, kvs)).rules!.find(r => r.ruleId === 'RET')!.status, 'Removed');
  jira.setIssue('10001', { status: 'network_error', message: 'Synthetic read failure' });
  const before = kvs.getCalls;
  const failed = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(failed.status, 'network_error');
  assert.equal(failed.rules, undefined);
  assert.equal(kvs.getCalls, before);
  jira.setIssue('10001', valid);
  jira.setPerm('10001', { status: 'unknown', message: 'Synthetic permission failure' });
  assert.equal((await loadIssueReviewState(ctxIssue1, jira, kvs)).canEdit, false);
  assert.equal((await recordCheck(ctxIssue1, jira, kvs, {
    ruleId: 'RET', expectedGeneration: 1, expectedRevision: 1, viewedDigest: digest,
    operationId: 'e1-denied', evidenceRef: 'SYNTHETIC', input: 7, observedResult: true
  })).status, 'denied');
});

test('E1 an observation for one edited predicate cannot approve a later predicate with the same answer', async () => {
  const jira = new MockJiraPort();
  const kvs = new InMemoryKvs();
  const setThreshold = (threshold: number): void => jira.setIssue('10001', {
    status: 'ok', description: makeAdf(['Acceptance checks',
      `RET | Refund allowed | age_days <= ${threshold}`, 'End checks']), updated: `synthetic-${threshold}`
  });
  jira.setPerm('10001', { status: 'ok', canEdit: true });
  setThreshold(7);
  const initial = (await loadIssueReviewState(ctxIssue1, jira, kvs)).rules![0];
  await recordBaseline(ctxIssue1, jira, kvs, { ruleId: 'RET', expectedGeneration: 1,
    expectedRevision: 0, viewedDigest: initial.currentDigest!, operationId: 'e1-revision-base',
    evidenceRef: 'SYNTHETIC', observations: [{ input: 7, observedResult: true }] });
  setThreshold(30);
  const thirty = (await loadIssueReviewState(ctxIssue1, jira, kvs)).rules![0];
  await recordCheck(ctxIssue1, jira, kvs, { ruleId: 'RET', expectedGeneration: 1,
    expectedRevision: 1, viewedDigest: thirty.currentDigest!, operationId: 'e1-thirty-check',
    evidenceRef: 'SYNTHETIC-30', input: 8, observedResult: true });
  setThreshold(20);
  const twenty = (await loadIssueReviewState(ctxIssue1, jira, kvs)).rules![0];
  assert.equal(twenty.directionCoverage?.readyToRebaseline, false);
  const result = await rebaselineRule(ctxIssue1, jira, kvs, { ruleId: 'RET', expectedGeneration: 1,
    expectedRevision: 2, viewedDigest: twenty.currentDigest!, operationId: 'e1-twenty-approve', evidenceRef: 'SYNTHETIC-20' });
  assert.equal(result.status, 'validation_error');
});

test('C3 only one new ID can take the final registry slot and every approved removal remains visible', async () => {
  const kvs = new InMemoryKvs();
  const jira = new MockJiraPort();
  jira.setPerm(ctxIssue1.issueId, { status: 'ok', canEdit: true });

  function setRows(...ids: string[]): void {
    jira.setIssue(ctxIssue1.issueId, {
      status: 'ok',
      description: makeAdf(['Acceptance checks', ...ids.map(id => `${id} | Allowed | age_days <= 7`), 'End checks']),
      updated: '2026-12-21T10:00:00Z'
    });
  }

  async function approve(ruleId: string): Promise<MutationResult> {
    const panel = await loadIssueReviewState(ctxIssue1, jira, kvs);
    const view = panel.rules?.find(rule => rule.ruleId === ruleId);
    assert.ok(view?.currentDigest);
    return recordBaseline(ctxIssue1, jira, kvs, {
      ruleId, viewedDigest: view.currentDigest, expectedGeneration: 1, expectedRevision: 0,
      operationId: `register-${ruleId}`, evidenceRef: 'SYNTHETIC',
      observations: [{ input: 7, observedResult: true }]
    });
  }

  for (let n = 1; n < 32; n += 1) {
    setRows(`R${n}`);
    assert.equal((await approve(`R${n}`)).status, 'ok');
  }
  setRows('R32', 'R33');
  const results = await Promise.all([approve('R32'), approve('R33')]);
  assert.deepEqual(results.map(result => result.status).sort(), ['capacity_exceeded', 'ok']);
  const declined = results[0].status === 'capacity_exceeded' ? 'R32' : 'R33';
  const accepted = declined === 'R32' ? 'R33' : 'R32';
  assert.match(results.find(result => result.status === 'capacity_exceeded')?.message ?? '', /32/);
  assert.equal((await approve(declined)).status, 'capacity_exceeded');
  assert.equal((await approve(accepted)).status, 'idempotent');

  setRows(declined);
  const after = await loadIssueReviewState(ctxIssue1, jira, kvs);
  assert.equal(after.rules?.find(rule => rule.ruleId === declined)?.status, 'No baseline');
  assert.equal(after.rules?.filter(rule => rule.status === 'Removed').length, 32);
  assert.equal(after.rules?.find(rule => rule.ruleId === accepted)?.status, 'Removed');
});

test('C3 concurrent registrations retain all IDs after repeated contention and reuse the same ID slot', async () => {
  const kvs = new InMemoryKvs();
  const ids = Array.from({ length: 12 }, (_, index) => `R${index + 1}`);
  await Promise.all([...ids, ...ids].map(id => ensureRuleRegistered(kvs, 'scope', 1, id)));
  assert.deepEqual(new Set(await listRegisteredRuleIds(kvs, 'scope', 1)), new Set(ids));

  // A duplicate allocation in the race above would leave too few slots for these IDs.
  for (let n = 13; n <= 32; n += 1) {
    await ensureRuleRegistered(kvs, 'scope', 1, `R${n}`);
  }
  await ensureRuleRegistered(kvs, 'scope', 1, 'R1');
  assert.equal((await listRegisteredRuleIds(kvs, 'scope', 1)).length, 32);
  await assert.rejects(ensureRuleRegistered(kvs, 'scope', 1, 'R33'), /32/);
  await ensureRuleRegistered(kvs, 'scope', 2, 'R33');
  assert.deepEqual(await listRegisteredRuleIds(kvs, 'scope', 2), ['R33']);
});
