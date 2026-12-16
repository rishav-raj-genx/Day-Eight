import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRules, evaluateRule } from '../src/domain/compare';
import { parseRuleText } from '../src/domain/parse';
import { generateTestCard } from '../src/domain/testVector';
import { GeneratedTestCard } from '../src/domain/types';

test('B4 generates witness at 8 and control cases at 7 and 31 for refund rule', () => {
  const oldRule = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 7', 'End checks'].join('\n')
  ).rules[0];
  const newRule = parseRuleText(
    ['Acceptance checks', 'RET | Refund allowed | age_days <= 30', 'End checks'].join('\n')
  ).rules[0];

  const comparison = compareRules(oldRule, newRule);
  const card = generateTestCard(oldRule, newRule, comparison);

  assert.equal(card.hasDistinguishingInput, true);
  assert.equal(card.primaryCase?.input, 8);
  assert.equal(card.primaryCase?.previousExpectation, false);
  assert.equal(card.primaryCase?.newExpectation, true);
  assert.deepEqual(
    card.controlCases.map((c) => c.input),
    [7, 31]
  );

  // Reparse the exported JSON vector and assert every claimed witness produces different answers
  const serialized = JSON.stringify(card.jsonVector);
  const reparsed = JSON.parse(serialized) as GeneratedTestCard['jsonVector'];
  const witnessCases = reparsed.cases.filter((c) => c.kind === 'witness');
  assert.ok(witnessCases.length >= 1);
  for (const w of witnessCases) {
    const oldVal = evaluateRule(oldRule, w.input);
    const newVal = evaluateRule(newRule, w.input);
    assert.notEqual(oldVal, newVal, `Witness ${w.input} must flip outcome`);
    assert.equal(oldVal, w.previousExpectation);
    assert.equal(newVal, w.newExpectation);
  }
});

test('B4 produces distinct input for strict comparator and no input for equivalent or unit-changed rules', () => {
  const bagOld = parseRuleText(
    ['Acceptance checks', 'BAG | Carry-on permitted | weight_grams < 8000', 'End checks'].join('\n')
  ).rules[0];
  const bagNew = parseRuleText(
    ['Acceptance checks', 'BAG | Carry-on permitted | weight_grams <= 8000', 'End checks'].join('\n')
  ).rules[0];

  const bagCard = generateTestCard(bagOld, bagNew, compareRules(bagOld, bagNew));
  assert.equal(bagCard.hasDistinguishingInput, true);
  assert.equal(bagCard.primaryCase?.input, 8000);

  const equivNew = parseRuleText(
    ['Acceptance checks', 'BAG | Carry-on permitted | weight_grams <= 7999', 'End checks'].join('\n')
  ).rules[0];
  const equivCard = generateTestCard(bagOld, equivNew, compareRules(bagOld, equivNew));
  assert.equal(equivCard.hasDistinguishingInput, false);
  assert.equal(equivCard.primaryCase, null);
  assert.match(equivCard.givenWhenThen, /no distinguishing input/i);

  const unitChanged = parseRuleText(
    ['Acceptance checks', 'BAG | Carry-on permitted | weight_kilograms < 8', 'End checks'].join('\n')
  ).rules[0];
  const unitCard = generateTestCard(bagOld, unitChanged, compareRules(bagOld, unitChanged));
  assert.equal(unitCard.hasDistinguishingInput, false);
  assert.equal(unitCard.primaryCase, null);
});
