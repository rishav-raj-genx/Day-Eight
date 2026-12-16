import {
  Comparator,
  ComparisonResult,
  DiffInterval,
  DOMAIN_MAX,
  DOMAIN_MIN,
  ParsedRule
} from './types';

export function evaluatePredicate(
  operator: Comparator,
  threshold: number,
  input: number
): boolean {
  switch (operator) {
    case '<':
      return input < threshold;
    case '<=':
      return input <= threshold;
    case '>':
      return input > threshold;
    case '>=':
      return input >= threshold;
    case '==':
      return input === threshold;
    case '!=':
      return input !== threshold;
  }
}

export function evaluateRule(rule: ParsedRule, input: number): boolean {
  return evaluatePredicate(rule.operator, rule.threshold, input);
}

function buildBreakpoints(
  oldThreshold: number,
  newThreshold: number,
  domainMin: number,
  domainMax: number
): number[] {
  const maxExclusive = domainMax + 1;
  const candidates = [
    domainMin,
    maxExclusive,
    oldThreshold,
    oldThreshold + 1,
    newThreshold,
    newThreshold + 1
  ];
  const clipped = candidates.map((v) => Math.max(domainMin, Math.min(maxExclusive, v)));
  return Array.from(new Set(clipped)).sort((a, b) => a - b);
}

function findAdjacentStableBoundary(
  oldRule: ParsedRule,
  newRule: ParsedRule,
  start: number,
  end: number,
  domainMin: number,
  domainMax: number
): { input: number | null; result: boolean | null } {
  const candidates = [start - 1, end + 1];
  for (const candidate of candidates) {
    if (candidate < domainMin || candidate > domainMax) continue;
    const oldVal = evaluateRule(oldRule, candidate);
    const newVal = evaluateRule(newRule, candidate);
    if (oldVal === newVal) {
      return { input: candidate, result: oldVal };
    }
  }
  return { input: null, result: null };
}

export function compareRules(
  oldRule: ParsedRule,
  newRule: ParsedRule,
  domainMin: number = DOMAIN_MIN,
  domainMax: number = DOMAIN_MAX
): ComparisonResult {
  const mismatches: string[] = [];
  if (oldRule.id !== newRule.id) {
    mismatches.push(`rule ID changed (${oldRule.id} → ${newRule.id})`);
  }
  if (oldRule.label !== newRule.label) {
    mismatches.push(`label changed ("${oldRule.label}" → "${newRule.label}")`);
  }
  if (oldRule.variable !== newRule.variable) {
    mismatches.push(`variable changed (${oldRule.variable} → ${newRule.variable})`);
  }
  if (oldRule.unit !== newRule.unit) {
    mismatches.push(`unit changed (${oldRule.unit} → ${newRule.unit})`);
  }

  if (mismatches.length > 0) {
    return {
      ruleId: newRule.id,
      status: 'meaning_changed',
      meaningMismatchReason: mismatches.join('; '),
      oldExpression: oldRule.rawExpression,
      newExpression: newRule.rawExpression,
      intervals: [],
      totalChanged: 0,
      smallestWitness: null,
      witnessesByDirection: {
        falseToTrue: null,
        trueToFalse: null
      },
      domainScope: { min: domainMin, max: domainMax }
    };
  }

  const bps = buildBreakpoints(oldRule.threshold, newRule.threshold, domainMin, domainMax);
  const rawDiffs: Array<{ start: number; end: number; oldResult: boolean; newResult: boolean }> = [];

  for (let i = 0; i < bps.length - 1; i += 1) {
    const start = bps[i];
    const end = bps[i + 1] - 1;
    if (start > end) continue;
    const oldResult = evaluateRule(oldRule, start);
    const newResult = evaluateRule(newRule, start);
    if (oldResult !== newResult) {
      const prev = rawDiffs[rawDiffs.length - 1];
      if (
        prev &&
        prev.end + 1 === start &&
        prev.oldResult === oldResult &&
        prev.newResult === newResult
      ) {
        prev.end = end;
      } else {
        rawDiffs.push({ start, end, oldResult, newResult });
      }
    }
  }

  const intervals: DiffInterval[] = rawDiffs.map((d) => {
    const stable = findAdjacentStableBoundary(
      oldRule,
      newRule,
      d.start,
      d.end,
      domainMin,
      domainMax
    );
    return {
      start: d.start,
      end: d.end,
      count: d.end - d.start + 1,
      firstInput: d.start,
      oldResult: d.oldResult,
      newResult: d.newResult,
      adjacentStableInput: stable.input,
      adjacentStableResult: stable.result
    };
  });

  const totalChanged = intervals.reduce((acc, item) => acc + item.count, 0);
  const falseToTrue = intervals.find((item) => !item.oldResult && item.newResult) ?? null;
  const trueToFalse = intervals.find((item) => item.oldResult && !item.newResult) ?? null;

  return {
    ruleId: newRule.id,
    status: intervals.length === 0 ? 'equivalent' : 'changed',
    oldExpression: oldRule.rawExpression,
    newExpression: newRule.rawExpression,
    intervals,
    totalChanged,
    smallestWitness: intervals[0] ?? null,
    witnessesByDirection: {
      falseToTrue,
      trueToFalse
    },
    domainScope: { min: domainMin, max: domainMax }
  };
}

export interface RuleSetComparison {
  matched: ComparisonResult[];
  added: ParsedRule[];
  removed: ParsedRule[];
}

export function compareRuleSets(
  oldRules: ParsedRule[],
  newRules: ParsedRule[],
  domainMin: number = DOMAIN_MIN,
  domainMax: number = DOMAIN_MAX
): RuleSetComparison {
  const oldById = new Map<string, ParsedRule>();
  for (const rule of oldRules) {
    oldById.set(rule.id, rule);
  }
  const newById = new Map<string, ParsedRule>();
  for (const rule of newRules) {
    newById.set(rule.id, rule);
  }

  const matched: ComparisonResult[] = [];
  const added: ParsedRule[] = [];
  const removed: ParsedRule[] = [];

  for (const newRule of newRules) {
    const oldRule = oldById.get(newRule.id);
    if (!oldRule) {
      added.push(newRule);
    } else {
      matched.push(compareRules(oldRule, newRule, domainMin, domainMax));
    }
  }

  for (const oldRule of oldRules) {
    if (!newById.has(oldRule.id)) {
      removed.push(oldRule);
    }
  }

  return { matched, added, removed };
}
