import assert from 'node:assert/strict';
import test from 'node:test';
import { authorRule, ResponseGate, reviewNote, rangeBands } from '../src/frontend/presentation';
import { sampleReview } from '../src/server/sample';
import { parseJiraDescription } from '../src/domain/parse';
import { compareRules } from '../src/domain/compare';
import { evaluateRuleReview } from '../src/domain/review';
import type { ParsedRule } from '../src/domain/types';

function parse(line: string): ParsedRule {
  const result = parseJiraDescription({ type: 'doc', version: 1,
    content: ['Acceptance checks', line, 'End checks'].map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
  assert.equal(result.status, 'ok');
  return result.rules[0];
}

test('D1 sample derives day 8, 23 changed inputs and two examples that miss the edit', () => {
  const sample = sampleReview();
  assert.equal(sample.canEdit, false);
  assert.equal(sample.issueId, 'sample');
  const ret = sample.rules?.find(rule => rule.ruleId === 'RET');
  assert.ok(ret);
  assert.equal(ret.testCard?.primaryCase?.input, 8);
  assert.equal(ret.comparison?.totalChanged, 23);
  assert.equal(ret.replay?.distinguishingExamples.length, 0);
  const range = rangeBands(ret);
  assert.ok(range);
  assert.equal(range.min, 6);
  assert.equal(range.max, 32);
  assert.equal(range.bands.filter(band => band.decision === 'Previous').reduce((sum, band) => sum + band.count, 0), 27);
  const note = reviewNote(ret);
  assert.match(note, /age_days <= 7/);
  assert.match(note, /age_days <= 30/);
  assert.match(note, /Illustrative sample only/);
  assert.match(note, /not fresh test runs/);
});

test('D2 rejects older responses on refresh and navigation; author helper output reparses', () => {
  const gate = new ResponseGate();
  const old = gate.next();
  const current = gate.next();
  assert.equal(gate.accepts(old), false);
  assert.equal(gate.accepts(current), true);
  gate.next();
  assert.equal(gate.accepts(current), false);
  const line = authorRule('CABIN', 'Cabin bag allowed', 'weight_grams', '<', '9217');
  assert.equal(parse(line).threshold, 9217);
  assert.throws(() => authorRule('BAG', 'bad|row', 'weight_grams', '<', '1'));
  assert.throws(() => authorRule('BAG', 'Bag', 'weight_grams', '<', '1000001'));
});

test('D3 unseen ID and threshold: strict change, equivalent edit, renamed unit and duplicate line', () => {
  for (const threshold of [8000, 9217]) {
    const old = parse(`CABIN | Cabin bag allowed | weight_grams < ${threshold}`);
    const current = parse(`CABIN | Cabin bag allowed | weight_grams <= ${threshold}`);
    const comparison = compareRules(old, current);
    assert.equal(comparison.totalChanged, 1);
    assert.equal(comparison.smallestWitness?.firstInput, threshold);
    assert.equal(comparison.smallestWitness?.oldResult, false);
    assert.equal(comparison.smallestWitness?.newResult, true);
    assert.equal(compareRules(old, parse(`CABIN | Cabin bag allowed | weight_grams <= ${threshold - 1}`)).status, 'equivalent');
    assert.equal(compareRules(old, parse(`CABIN | Cabin bag allowed | weight_kilograms < ${threshold}`)).status, 'meaning_changed');
  }
  const invalid = parseJiraDescription({ type: 'doc', content: ['Acceptance checks',
    'BAG | Bag allowed | weight_grams < 8000', 'BAG | Bag allowed | weight_grams <= 8000', 'End checks']
    .map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.issues.find(issue => issue.code === 'duplicate_id')?.lineNumber, 2);
  assert.match(reviewNote(evaluateRuleReview(parse('CABIN | Cabin bag allowed | weight_grams < 9217'), null)), /Manual review required/);
});

test('D2 author accepts an 80-character trimmed label and refuses 81 before generating a line', () => {
  const label = 'A'.repeat(80);
  const line = authorRule('LIMIT', `  ${label}  `, 'age_days', '<=', '10');
  assert.equal(parse(line).label, label);
  assert.throws(() => authorRule('LIMIT', `${label}B`, 'age_days', '<=', '10'), /80/);
});
