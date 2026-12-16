import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRules, compareRuleSets, evaluatePredicate } from '../src/domain/compare';
import { Comparator, ParsedRule } from '../src/domain/types';

function makeRule(
  operator: Comparator,
  threshold: number,
  overrides: Partial<ParsedRule> = {}
): ParsedRule {
  return {
    id: overrides.id ?? 'R1',
    label: overrides.label ?? 'Rule',
    variable: overrides.variable ?? 'x',
    unit: overrides.unit ?? 'whole units',
    operator,
    threshold,
    rawExpression: `${overrides.variable ?? 'x'} ${operator} ${threshold}`,
    rawLine: `${overrides.id ?? 'R1'} | ${overrides.label ?? 'Rule'} | ${overrides.variable ?? 'x'} ${operator} ${threshold}`,
    lineNumber: overrides.lineNumber ?? 1
  };
}

test('B2 verifies all six specification oracles over 0..1,000,000', () => {
  // 1. x <= 7 -> x <= 30: 8-30 inclusive, 23 changed, first 8, false -> true
  const c1 = compareRules(makeRule('<=', 7), makeRule('<=', 30));
  assert.equal(c1.status, 'changed');
  assert.equal(c1.totalChanged, 23);
  assert.equal(c1.intervals.length, 1);
  assert.equal(c1.intervals[0].start, 8);
  assert.equal(c1.intervals[0].end, 30);
  assert.equal(c1.smallestWitness?.firstInput, 8);
  assert.equal(c1.smallestWitness?.oldResult, false);
  assert.equal(c1.smallestWitness?.newResult, true);

  // 2. x <= 7 -> x < 8: equivalent
  const c2 = compareRules(makeRule('<=', 7), makeRule('<', 8));
  assert.equal(c2.status, 'equivalent');
  assert.equal(c2.totalChanged, 0);
  assert.equal(c2.smallestWitness, null);

  // 3. x <= 7 -> x < 7: only 7, true -> false
  const c3 = compareRules(makeRule('<=', 7), makeRule('<', 7));
  assert.equal(c3.status, 'changed');
  assert.equal(c3.totalChanged, 1);
  assert.equal(c3.intervals[0].start, 7);
  assert.equal(c3.intervals[0].end, 7);
  assert.equal(c3.smallestWitness?.oldResult, true);
  assert.equal(c3.smallestWitness?.newResult, false);

  // 4. x >= 5000 -> x >= 7500: 5000-7499, 2500 changed, true -> false
  const c4 = compareRules(makeRule('>=', 5000), makeRule('>=', 7500));
  assert.equal(c4.status, 'changed');
  assert.equal(c4.totalChanged, 2500);
  assert.equal(c4.intervals[0].start, 5000);
  assert.equal(c4.intervals[0].end, 7499);
  assert.equal(c4.smallestWitness?.firstInput, 5000);
  assert.equal(c4.smallestWitness?.oldResult, true);
  assert.equal(c4.smallestWitness?.newResult, false);

  // 5. x == 2 -> x == 4: inputs 2 and 4, opposite directions, 3 unchanged
  const c5 = compareRules(makeRule('==', 2), makeRule('==', 4));
  assert.equal(c5.status, 'changed');
  assert.equal(c5.totalChanged, 2);
  assert.equal(c5.intervals.length, 2);
  assert.deepEqual(
    c5.intervals.map((i) => ({ start: i.start, end: i.end, old: i.oldResult, new: i.newResult })),
    [
      { start: 2, end: 2, old: true, new: false },
      { start: 4, end: 4, old: false, new: true }
    ]
  );
  assert.equal(c5.witnessesByDirection.trueToFalse?.firstInput, 2);
  assert.equal(c5.witnessesByDirection.falseToTrue?.firstInput, 4);

  // 6. x > 1000000 -> x == 0: only 0, false -> true
  const c6 = compareRules(makeRule('>', 1_000_000), makeRule('==', 0));
  assert.equal(c6.status, 'changed');
  assert.equal(c6.totalChanged, 1);
  assert.equal(c6.intervals[0].start, 0);
  assert.equal(c6.intervals[0].end, 0);
  assert.equal(c6.smallestWitness?.oldResult, false);
  assert.equal(c6.smallestWitness?.newResult, true);
});

test('B2 exhaustive small-domain oracle agrees with compareRules across all 6 operators', () => {
  const ops: Comparator[] = ['<', '<=', '>', '>=', '==', '!='];
  const smallMin = 0;
  const smallMax = 6;
  const thresholds = [0, 1, 3, 5, 6, 7];

  for (const op1 of ops) {
    for (const t1 of thresholds) {
      for (const op2 of ops) {
        for (const t2 of thresholds) {
          const r1 = makeRule(op1, t1);
          const r2 = makeRule(op2, t2);
          const res = compareRules(r1, r2, smallMin, smallMax);

          // Exhaustive brute-force oracle on 0..6
          const differingInputs: number[] = [];
          for (let x = smallMin; x <= smallMax; x += 1) {
            if (evaluatePredicate(op1, t1, x) !== evaluatePredicate(op2, t2, x)) {
              differingInputs.push(x);
            }
          }

          assert.equal(
            res.totalChanged,
            differingInputs.length,
            `Count mismatch for ${r1.rawExpression} vs ${r2.rawExpression}`
          );

          const expanded: number[] = [];
          for (const interval of res.intervals) {
            for (let x = interval.start; x <= interval.end; x += 1) {
              expanded.push(x);
              assert.equal(evaluatePredicate(op1, t1, x), interval.oldResult);
              assert.equal(evaluatePredicate(op2, t2, x), interval.newResult);
            }
          }
          assert.deepEqual(
            expanded,
            differingInputs,
            `Interval mismatch for ${r1.rawExpression} vs ${r2.rawExpression}`
          );
        }
      }
    }
  }
});

test('B2 detects meaning changes and handles row reordering + removal', () => {
  const meaning = compareRules(
    makeRule('<=', 7, { id: 'RET', label: 'Refund allowed', variable: 'age_days', unit: 'days' }),
    makeRule('<=', 7, { id: 'RET', label: 'Exchange allowed', variable: 'age_days', unit: 'days' })
  );
  assert.equal(meaning.status, 'meaning_changed');

  const unitChange = compareRules(
    makeRule('<', 8000, { id: 'BAG', label: 'Carry-on', variable: 'weight_grams', unit: 'grams' }),
    makeRule('<', 8, { id: 'BAG', label: 'Carry-on', variable: 'weight_kilograms', unit: 'kilograms' })
  );
  assert.equal(unitChange.status, 'meaning_changed');

  const oldSet = [
    makeRule('<=', 7, { id: 'RET' }),
    makeRule('>=', 5000, { id: 'SHIP' }),
    makeRule('==', 1, { id: 'VIP' })
  ];
  const newSet = [
    makeRule('>=', 5000, { id: 'SHIP' }),
    makeRule('<=', 30, { id: 'RET' })
  ];
  const setComp = compareRuleSets(oldSet, newSet);
  assert.equal(setComp.matched.length, 2);
  assert.equal(setComp.removed.map((r) => r.id).join(','), 'VIP');
  assert.equal(setComp.added.length, 0);
});
