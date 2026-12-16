import { parseJiraDescription } from '../domain/parse';
import { evaluateRuleReview, toStoredRuleSnapshot } from '../domain/review';
import type { IssueReviewStateResponse } from './reviewService';
import { SAMPLE_BLOCK } from '../frontend/presentation';

/** Sample evidence is manufactured for this preview only; this function never receives a storage adapter. */
export function sampleReview(): IssueReviewStateResponse {
  const parse = (block: string) => parseJiraDescription({ type: 'doc', version: 1,
    content: block.split('\n').map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
  const old = parse(SAMPLE_BLOCK).rules;
  const current = parse(SAMPLE_BLOCK.replace('<= 7', '<= 30')).rules;
  const now = new Date().toISOString();
  return { status: 'ok', issueKey: 'SAMPLE ONLY', issueId: 'sample', canEdit: false,
    generation: 0, lastReadAt: now, parseStatus: 'ok', rules: current.map(rule => {
      const baseline = old.find(previous => previous.id === rule.id);
      if (!baseline) throw new Error('Sample baseline is missing.');
      return evaluateRuleReview(rule, { ruleId: rule.id, generation: 0, revision: 1,
        operationId: 'sample', rule: toStoredRuleSnapshot(baseline), previousRule: null,
        examples: rule.id === 'RET' ? [7, 31].map(input => ({ id: `sample-${input}`, input,
          observedResult: input === 7, evidenceRef: 'Illustrative sample only', observedAt: now,
          ruleRevision: 'sample', synthetic: true })) : [], candidateChecks: [],
        evidenceRef: 'Illustrative sample only', reviewedBy: 'Sample', reviewedAt: now, jiraUpdatedAt: null });
    }) };
}
