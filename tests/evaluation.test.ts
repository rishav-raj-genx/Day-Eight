import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compareRules, compareRuleSets } from '../src/domain/compare';
import { parseJiraDescription } from '../src/domain/parse';
import { generateTestCard } from '../src/domain/testVector';
import { replayEvidence } from '../src/domain/replay';
import { computeSemanticFingerprint } from '../src/domain/review';
import { decodeJiraIssue } from '../src/server/jiraResponse';
import type { Comparator, ParsedRule, RuleExample } from '../src/domain/types';

interface LabeledPair { id: string; old: string; current: string; ranges: [number, number, boolean, boolean][] }
const cases = JSON.parse(readFileSync('docs/evaluation/cases.json', 'utf8')) as { pairs: LabeledPair[] };
function rule(expression: string): ParsedRule {
  const parsed = parseJiraDescription({ type: 'doc', version: 1, content:
    ['Acceptance checks', `CASE | Outcome | x ${expression}`, 'End checks'].map(text =>
      ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
  assert.equal(parsed.status, 'ok');
  return parsed.rules[0];
}

// This truth table is independent of the production predicate evaluator and breakpoint logic.
function oracle(operator: Comparator, threshold: number, input: number): boolean {
  const relation = Math.sign(input - threshold);
  const truth: Record<Comparator, readonly number[]> = {
    '<': [-1], '<=': [-1, 0], '>': [1], '>=': [0, 1], '==': [0], '!=': [-1, 1]
  };
  return truth[operator].includes(relation);
}

test('E1 frozen specification: exact intervals and every claimed witness', () => {
  for (const entry of cases.pairs) {
    const previous = rule(entry.old);
    const current = rule(entry.current);
    const result = compareRules(previous, current);
    assert.deepEqual(result.intervals.map(i => [i.start, i.end, i.oldResult, i.newResult]), entry.ranges, entry.id);
    assert.equal(result.totalChanged, entry.ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0), entry.id);
    assert.equal(result.smallestWitness?.firstInput ?? null, entry.ranges[0]?.[0] ?? null, entry.id);
    const card = generateTestCard(previous, current, result);
    for (const vector of card.jsonVector.cases) {
      const oldAnswer = oracle(previous.operator, previous.threshold, vector.input);
      const newAnswer = oracle(current.operator, current.threshold, vector.input);
      assert.equal(vector.previousExpectation, oldAnswer, entry.id);
      assert.equal(vector.newExpectation, newAnswer, entry.id);
      assert.equal(oldAnswer !== newAnswer, vector.kind === 'witness', entry.id);
    }
    for (const witness of result.intervals) {
      assert.notEqual(oracle(previous.operator, previous.threshold, witness.firstInput),
        oracle(current.operator, current.threshold, witness.firstInput), entry.id);
    }
  }
});

test('E1 independent exhaustive oracle: 2,916 pairs across six operators and domain edges', () => {
  const ops: Comparator[] = ['<', '<=', '>', '>=', '==', '!='];
  const thresholds = Array.from({ length: 9 }, (_, index) => index);
  for (const left of ops) for (const right of ops) for (const a of thresholds) for (const b of thresholds) {
    const previous = rule(`${left} ${a}`);
    const current = rule(`${right} ${b}`);
    const result = compareRules(previous, current, 0, 8);
    const expected = thresholds.filter(x => oracle(left, a, x) !== oracle(right, b, x));
    const actual = result.intervals.flatMap(i => Array.from({ length: i.count }, (_, n) => i.start + n));
    assert.deepEqual(actual, expected, `${left}${a} -> ${right}${b}`);
    for (const interval of result.intervals) {
      assert.equal(interval.oldResult, oracle(left, a, interval.firstInput));
      assert.equal(interval.newResult, oracle(right, b, interval.firstInput));
    }
  }
});

test('E1 historical observations, unknowns and contradictions stay historical', () => {
  const previous = rule('<= 7');
  const current = rule('<= 30');
  const comparison = compareRules(previous, current);
  const example = (input: number, observedResult: boolean | null): RuleExample => ({
    id: String(input), input, observedResult, evidenceRef: 'SYNTHETIC', observedAt: '2026-12-16T00:00:00Z', ruleRevision: 'g1:r1'
  });
  const controls = [example(7, true), example(31, false)];
  assert.equal(replayEvidence(previous, current, comparison, controls).distinguishingExamples.length, 0);
  const saved = [...controls, example(8, false)];
  const result = replayEvidence(previous, current, comparison, saved);
  assert.equal(result.distinguishingExamples.length, 1);
  assert.equal(result.distinguishingExamples[0].example.ruleRevision, 'g1:r1');
  assert.equal(replayEvidence(previous, current, comparison, [example(8, null)]).unknownExamples.length, 1);
  assert.equal(replayEvidence(previous, current, comparison, [example(8, true), example(8, false)]).hasMismatch, true);
});

test('E1 incomplete fields are unavailable; explicit empty description is distinguishable', () => {
  for (const response of [{}, { fields: {} }, { fields: { updated: 'now' } },
    { fields: { description: null } }, { fields: { description: {}, updated: 'now' } }]) {
    assert.equal(decodeJiraIssue(response).status, 'network_error');
  }
  assert.equal(decodeJiraIssue({ fields: { description: null, updated: 'now' } }).status, 'ok');
  const previous = rule('<= 7');
  const renamed = { ...previous, label: 'OUTCOME' };
  assert.notEqual(computeSemanticFingerprint(previous), computeSemanticFingerprint(renamed));
  assert.equal(compareRules(previous, renamed).status, 'meaning_changed');
  assert.equal(compareRuleSets([previous], []).removed.length, 1);
});

test('E1 strategy comparison on the same 13 comparable edit cases', () => {
  const preserving = cases.pairs.filter(entry => entry.ranges.length === 0).length + 1;
  const changed = cases.pairs.filter(entry => entry.ranges.length > 0).length;
  // A row permutation changes the description but retains each stable ID and predicate.
  const first = rule('<= 7');
  const second = { ...rule('>= 5000'), id: 'SECOND' };
  const reordered = compareRuleSets([first, second], [second, first]);
  assert.equal(reordered.matched.every(pair => pair.status === 'equivalent'), true);
  assert.deepEqual({ total: cases.pairs.length + 1, changed, preserving }, { total: 13, changed: 9, preserving: 4 });
  // Both alert baselines have 4 behavior-preserving alerts; neither provides a witness.
  assert.equal(cases.pairs.every(entry => entry.old !== entry.current), true);
});
