import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRules } from '../src/domain/compare';
import { parseRuleText } from '../src/domain/parse';
import { addExample, removeExample, replayEvidence, updateExample } from '../src/domain/replay';
import { RuleExample } from '../src/domain/types';

function makeExample(id: string, input: number, observedResult: boolean | null): RuleExample {
  return {
    id,
    input,
    observedResult,
    evidenceRef: `QA-${id}`,
    observedAt: '2026-12-16T12:00:00Z',
    ruleRevision: 'rev-1',
    synthetic: true
  };
}

test('B3 proof: 7 and 31 agree with both refund rules; adding 8 detects the change', () => {
  const oldParsed = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 7', 'End checks'].join('\n')
  );
  const newParsed = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 30', 'End checks'].join('\n')
  );
  const oldRule = oldParsed.rules[0];
  const newRule = newParsed.rules[0];
  const comparison = compareRules(oldRule, newRule);

  // Run 1: baseline observations of true at 7 and false at 31
  const baselineExamples = [makeExample('1', 7, true), makeExample('2', 31, false)];
  const run1 = replayEvidence(oldRule, newRule, comparison, baselineExamples);

  assert.equal(run1.distinguishingExamples.length, 0);
  assert.equal(run1.compatibleExamples.length, 2);
  assert.equal(run1.untestedIntervals.length, 1);
  assert.equal(run1.gapStatus, 'gap');
  assert.equal(run1.hasMismatch, false);

  // Run 2: add baseline observation of false at 8
  const withEight = addExample(baselineExamples, makeExample('3', 8, false));
  const run2 = replayEvidence(oldRule, newRule, comparison, withEight);

  assert.equal(run2.distinguishingExamples.length, 1);
  assert.equal(run2.distinguishingExamples[0].example.input, 8);
  assert.equal(run2.compatibleExamples.length, 2);
  assert.equal(run2.untestedIntervals.length, 0);
  assert.equal(run2.gapStatus, 'covered');
});

test('B3 handles unknown observations, contradictions, mismatches, and CRUD bounds', () => {
  const oldRule = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 7', 'End checks'].join('\n')
  ).rules[0];
  const newRule = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 30', 'End checks'].join('\n')
  ).rules[0];
  const comparison = compareRules(oldRule, newRule);

  let list: RuleExample[] = [
    makeExample('1', 7, null),
    makeExample('2', 10, true), // mismatches oldRule (10 <= 7 is false)
    makeExample('3', 7, false)
  ];
  list = updateExample(list, '3', { observedResult: true });
  list = addExample(list, makeExample('4', 7, false)); // contradicts example 3

  const summary = replayEvidence(oldRule, newRule, comparison, list);
  assert.equal(summary.unknownExamples.length, 1);
  assert.equal(summary.hasMismatch, true);
  assert.deepEqual(summary.contradictoryInputs, [7]);

  const removed = removeExample(list, '4');
  assert.equal(removed.length, 3);
});
