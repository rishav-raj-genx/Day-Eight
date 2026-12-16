import { evaluateRule } from './compare';
import {
  ComparisonResult,
  DOMAIN_MAX,
  DOMAIN_MIN,
  IntervalCoverage,
  MAX_EXAMPLES_PER_RULE,
  ParsedRule,
  ReplayedExample,
  ReplaySummary,
  RuleExample
} from './types';

export function addExample(examples: RuleExample[], next: RuleExample): RuleExample[] {
  if (examples.length >= MAX_EXAMPLES_PER_RULE) {
    throw new Error(`At most ${MAX_EXAMPLES_PER_RULE} examples are allowed per rule.`);
  }
  if (!Number.isInteger(next.input) || next.input < DOMAIN_MIN || next.input > DOMAIN_MAX) {
    throw new Error(`Example input must be a whole integer between ${DOMAIN_MIN} and ${DOMAIN_MAX}.`);
  }
  return [...examples, next];
}

export function removeExample(examples: RuleExample[], exampleId: string): RuleExample[] {
  return examples.filter((ex) => ex.id !== exampleId);
}

export function updateExample(
  examples: RuleExample[],
  exampleId: string,
  patch: Partial<Omit<RuleExample, 'id'>>
): RuleExample[] {
  return examples.map((ex) => {
    if (ex.id !== exampleId) return ex;
    const updated = { ...ex, ...patch };
    if (!Number.isInteger(updated.input) || updated.input < DOMAIN_MIN || updated.input > DOMAIN_MAX) {
      throw new Error(`Example input must be a whole integer between ${DOMAIN_MIN} and ${DOMAIN_MAX}.`);
    }
    return updated;
  });
}

function findContradictoryInputs(examples: RuleExample[]): number[] {
  const seen = new Map<number, Set<boolean>>();
  for (const ex of examples) {
    if (ex.observedResult === null) continue;
    let set = seen.get(ex.input);
    if (!set) {
      set = new Set<boolean>();
      seen.set(ex.input, set);
    }
    set.add(ex.observedResult);
  }
  const contradictory: number[] = [];
  for (const [input, results] of seen.entries()) {
    if (results.size > 1) {
      contradictory.push(input);
    }
  }
  return contradictory.sort((a, b) => a - b);
}

export function replayEvidence(
  oldRule: ParsedRule,
  newRule: ParsedRule,
  comparison: ComparisonResult,
  examples: RuleExample[]
): ReplaySummary {
  const contradictoryInputs = findContradictoryInputs(examples);
  const replayedExamples: ReplayedExample[] = [];

  for (const example of examples) {
    const oldExpected = evaluateRule(oldRule, example.input);
    const newExpected = evaluateRule(newRule, example.input);

    if (example.observedResult === null) {
      replayedExamples.push({
        example,
        oldExpected,
        newExpected,
        matchesOld: null,
        matchesNew: null,
        distinguishes: false,
        status: 'unknown_observation'
      });
      continue;
    }

    const matchesOld = example.observedResult === oldExpected;
    const matchesNew = example.observedResult === newExpected;

    if (!matchesOld) {
      replayedExamples.push({
        example,
        oldExpected,
        newExpected,
        matchesOld,
        matchesNew,
        distinguishes: false,
        status: 'mismatch_with_old'
      });
      continue;
    }

    const distinguishes = oldExpected !== newExpected;
    replayedExamples.push({
      example,
      oldExpected,
      newExpected,
      matchesOld,
      matchesNew,
      distinguishes,
      status: distinguishes ? 'distinguishes' : 'compatible_with_both'
    });
  }

  const distinguishingExamples = replayedExamples.filter((r) => r.status === 'distinguishes');
  const compatibleExamples = replayedExamples.filter((r) => r.status === 'compatible_with_both');
  const unknownExamples = replayedExamples.filter((r) => r.status === 'unknown_observation');
  const hasMismatch =
    contradictoryInputs.length > 0 ||
    replayedExamples.some((r) => r.status === 'mismatch_with_old');

  const intervalCoverage: IntervalCoverage[] = comparison.intervals.map((interval) => {
    const coveringInputs = distinguishingExamples
      .map((r) => r.example.input)
      .filter((input) => input >= interval.start && input <= interval.end);
    return {
      interval,
      covered: coveringInputs.length > 0,
      coveringInputs
    };
  });

  const untestedIntervals = intervalCoverage
    .filter((ic) => !ic.covered)
    .map((ic) => ic.interval);

  let gapStatus: ReplaySummary['gapStatus'];
  if (comparison.status === 'equivalent') {
    gapStatus = 'no_change';
  } else if (comparison.status === 'changed' && untestedIntervals.length === 0) {
    gapStatus = 'covered';
  } else {
    gapStatus = 'gap';
  }

  return {
    ruleId: newRule.id,
    replayedExamples,
    distinguishingExamples,
    compatibleExamples,
    unknownExamples,
    contradictoryInputs,
    hasMismatch,
    intervalCoverage,
    untestedIntervals,
    gapStatus
  };
}
