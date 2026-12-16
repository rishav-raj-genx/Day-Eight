import { evaluateRule } from './compare';
import {
  ComparisonResult,
  DOMAIN_MAX,
  DOMAIN_MIN,
  GeneratedTestCard,
  ParsedRule,
  TestVectorCase
} from './types';

function buildControlCases(
  oldRule: ParsedRule,
  newRule: ParsedRule,
  comparison: ComparisonResult
): TestVectorCase[] {
  const candidates = new Set<number>();
  for (const interval of comparison.intervals) {
    if (interval.start - 1 >= DOMAIN_MIN) candidates.add(interval.start - 1);
    if (interval.end + 1 <= DOMAIN_MAX) candidates.add(interval.end + 1);
  }

  const controls: TestVectorCase[] = [];
  for (const input of Array.from(candidates).sort((a, b) => a - b)) {
    const oldVal = evaluateRule(oldRule, input);
    const newVal = evaluateRule(newRule, input);
    if (oldVal === newVal) {
      controls.push({
        kind: 'control',
        ruleId: newRule.id,
        label: newRule.label,
        variable: newRule.variable,
        unit: newRule.unit,
        input,
        previousExpectation: oldVal,
        newExpectation: newVal,
        reason: `Stable boundary control where both ${oldRule.rawExpression} and ${newRule.rawExpression} return ${oldVal}.`
      });
    }
  }
  return controls.slice(0, 4);
}

export function generateTestCard(
  oldRule: ParsedRule,
  newRule: ParsedRule,
  comparison: ComparisonResult
): GeneratedTestCard {
  if (comparison.status === 'meaning_changed') {
    const reason = comparison.meaningMismatchReason ?? 'Rule meaning changed.';
    return {
      ruleId: newRule.id,
      variable: newRule.variable,
      unit: newRule.unit,
      hasDistinguishingInput: false,
      primaryCase: null,
      controlCases: [],
      givenWhenThen: [
        `Rule ${newRule.id} (${newRule.label})`,
        `Status: Manual review required — no distinguishing input proposed.`,
        `Reason: ${reason}`
      ].join('\n'),
      jsonVector: {
        version: '1.0',
        ruleId: newRule.id,
        variable: newRule.variable,
        unit: newRule.unit,
        oldExpression: oldRule.rawExpression,
        newExpression: newRule.rawExpression,
        cases: []
      }
    };
  }

  if (comparison.status === 'equivalent' || !comparison.smallestWitness) {
    return {
      ruleId: newRule.id,
      variable: newRule.variable,
      unit: newRule.unit,
      hasDistinguishingInput: false,
      primaryCase: null,
      controlCases: [],
      givenWhenThen: [
        `Rule ${newRule.id} (${newRule.label})`,
        `Given ${oldRule.rawExpression} and ${newRule.rawExpression}`,
        `Then no distinguishing input exists on ${DOMAIN_MIN}..${DOMAIN_MAX} ${newRule.unit}.`
      ].join('\n'),
      jsonVector: {
        version: '1.0',
        ruleId: newRule.id,
        variable: newRule.variable,
        unit: newRule.unit,
        oldExpression: oldRule.rawExpression,
        newExpression: newRule.rawExpression,
        cases: []
      }
    };
  }

  const witness = comparison.smallestWitness;
  const primaryCase: TestVectorCase = {
    kind: 'witness',
    ruleId: newRule.id,
    label: newRule.label,
    variable: newRule.variable,
    unit: newRule.unit,
    input: witness.firstInput,
    previousExpectation: witness.oldResult,
    newExpectation: witness.newResult,
    reason: `Smallest distinguishing input (${witness.firstInput} ${newRule.unit}): under ${oldRule.rawExpression} expectation was ${witness.oldResult}; under ${newRule.rawExpression} expectation is ${witness.newResult}.`
  };

  const witnesses: TestVectorCase[] = [primaryCase];
  const { falseToTrue, trueToFalse } = comparison.witnessesByDirection;
  if (falseToTrue && trueToFalse) {
    const secondary =
      falseToTrue.firstInput === primaryCase.input ? trueToFalse : falseToTrue;
    witnesses.push({
      kind: 'witness',
      ruleId: newRule.id,
      label: newRule.label,
      variable: newRule.variable,
      unit: newRule.unit,
      input: secondary.firstInput,
      previousExpectation: secondary.oldResult,
      newExpectation: secondary.newResult,
      reason: `Opposite-direction witness (${secondary.firstInput} ${newRule.unit}): ${oldRule.rawExpression} gives ${secondary.oldResult}, ${newRule.rawExpression} gives ${secondary.newResult}.`
    });
  }

  const controlCases = buildControlCases(oldRule, newRule, comparison);
  const allCases = [...witnesses, ...controlCases];

  const givenWhenThen = [
    `Scenario: ${newRule.id} — ${newRule.label}`,
    `  Given the previous rule "${oldRule.rawExpression}" and current rule "${newRule.rawExpression}"`,
    `  When ${newRule.variable} = ${primaryCase.input} (${newRule.unit})`,
    `  Then previous expectation is ${primaryCase.previousExpectation} and current expectation is ${primaryCase.newExpectation}`
  ].join('\n');

  return {
    ruleId: newRule.id,
    variable: newRule.variable,
    unit: newRule.unit,
    hasDistinguishingInput: true,
    primaryCase,
    controlCases,
    givenWhenThen,
    jsonVector: {
      version: '1.0',
      ruleId: newRule.id,
      variable: newRule.variable,
      unit: newRule.unit,
      oldExpression: oldRule.rawExpression,
      newExpression: newRule.rawExpression,
      cases: allCases
    }
  };
}
