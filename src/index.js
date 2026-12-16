import Resolver from '@forge/resolver';
import {
  extractTrustedContext,
  ForgeJiraAdapter,
  ForgeKvsAdapter
} from './server/forgeAdapters';
import {
  clearIssueReviews,
  loadIssueReviewState,
  rebaselineRule,
  recordBaseline,
  recordCheck
} from './server/reviewService';

const resolver = new Resolver();
const jira = new ForgeJiraAdapter();
const kvs = new ForgeKvsAdapter();

resolver.define('loadReviewPanel', async (req) =>
  loadIssueReviewState(extractTrustedContext(req), jira, kvs));

resolver.define('trySample', async () => {
  const { sampleReview } = await import('./server/sample');
  return sampleReview();
});

resolver.define('getIssueSummary', async (req) => {
  const ctx = extractTrustedContext(req);
  const state = await loadIssueReviewState(ctx, jira, kvs);
  if (state.status !== 'ok') {
    return state;
  }

  if (state.parseStatus === 'empty') {
    return {
      ...state,
      status: 'no_description',
      rowCount: 0,
      issues: state.parseIssues ?? []
    };
  }

  const activeRules = (state.rules ?? [])
    .filter((r) => r.currentRule !== null)
    .map((r) => r.currentRule);

  return {
    ...state,
    rowCount: activeRules.length,
    issues: state.parseIssues ?? [],
    reviewViews: state.rules ?? [],
    rules: activeRules
  };
});

resolver.define('recordBaseline', async (req) => {
  const ctx = extractTrustedContext(req);
  const payload = req?.payload || {};
  return recordBaseline(ctx, jira, kvs, {
    ruleId: payload.ruleId,
    expectedGeneration: payload.expectedGeneration,
    expectedRevision: payload.expectedRevision,
    viewedDigest: payload.viewedDigest,
    operationId: payload.operationId,
    evidenceRef: payload.evidenceRef,
    observations: payload.observations
  });
});

resolver.define('recordCheck', async (req) => {
  const ctx = extractTrustedContext(req);
  const payload = req?.payload || {};
  return recordCheck(ctx, jira, kvs, {
    ruleId: payload.ruleId,
    expectedGeneration: payload.expectedGeneration,
    expectedRevision: payload.expectedRevision,
    viewedDigest: payload.viewedDigest,
    operationId: payload.operationId,
    input: payload.input,
    observedResult: payload.observedResult,
    evidenceRef: payload.evidenceRef,
    synthetic: payload.synthetic
  });
});

resolver.define('rebaselineRule', async (req) => {
  const ctx = extractTrustedContext(req);
  const payload = req?.payload || {};
  return rebaselineRule(ctx, jira, kvs, {
    ruleId: payload.ruleId,
    expectedGeneration: payload.expectedGeneration,
    expectedRevision: payload.expectedRevision,
    viewedDigest: payload.viewedDigest,
    operationId: payload.operationId,
    evidenceRef: payload.evidenceRef
  });
});

resolver.define('clearIssueReviews', async (req) => {
  const ctx = extractTrustedContext(req);
  const payload = req?.payload || {};
  return clearIssueReviews(ctx, jira, kvs, {
    expectedGeneration: payload.expectedGeneration,
    operationId: payload.operationId,
    confirmClear: payload.confirmClear
  });
});

export const handler = resolver.getDefinitions();
