import { createHash } from 'node:crypto';
import { compareRules, evaluateRule } from './compare';
import { replayEvidence } from './replay';
import { generateTestCard } from './testVector';
import {
  ComparisonResult,
  DOMAIN_MAX,
  DOMAIN_MIN,
  GeneratedTestCard,
  MAX_EXAMPLES_PER_RULE,
  ParsedRule,
  ReplaySummary,
  RuleExample
} from './types';

export const MAX_EVIDENCE_REF_LENGTH = 40;

export type ReviewStatusLabel =
  | 'No baseline'
  | 'Reviewed'
  | 'Changed · no saved example catches it'
  | 'Changed · prior example catches it'
  | 'Check meaning'
  | 'Removed'
  | 'Unavailable';

export interface StoredRuleSnapshot {
  id: string;
  label: string;
  variable: string;
  unit: string;
  operator: ParsedRule['operator'];
  threshold: number;
  rawExpression: string;
  semanticFingerprint: string;
  ruleDigest: string;
}

export interface StoredRuleRevision {
  ruleId: string;
  generation: number;
  revision: number;
  operationId: string;
  rule: StoredRuleSnapshot;
  previousRule: StoredRuleSnapshot | null;
  examples: RuleExample[];
  candidateChecks: RuleExample[];
  evidenceRef: string;
  reviewedBy: string;
  reviewedAt: string;
  jiraUpdatedAt: string | null;
  unconfirmed?: boolean;
}

export interface DirectionCoverageStatus {
  requiredDirections: Array<'falseToTrue' | 'trueToFalse'>;
  satisfiedDirections: Array<'falseToTrue' | 'trueToFalse'>;
  missingDirections: Array<'falseToTrue' | 'trueToFalse'>;
  hasMismatch: boolean;
  readyToRebaseline: boolean;
}

export interface RuleReviewView {
  ruleId: string;
  status: ReviewStatusLabel;
  currentRule: ParsedRule | null;
  currentDigest: string | null;
  currentFingerprint: string | null;
  storedRevision: StoredRuleRevision | null;
  isEquivalentExpression: boolean;
  equivalenceNote: string | null;
  comparison: ComparisonResult | null;
  replay: ReplaySummary | null;
  testCard: GeneratedTestCard | null;
  directionCoverage: DirectionCoverageStatus | null;
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ');
}

export function canonicalExpression(rule: Pick<ParsedRule, 'variable' | 'operator' | 'threshold'>): string {
  return `${rule.variable} ${rule.operator} ${rule.threshold}`;
}

/**
 * Stable semantic fingerprint over normalized label, ID, unit, variable, domain, operator, and threshold.
 * Whitespace and row order do not affect this fingerprint.
 */
export function computeSemanticFingerprint(rule: ParsedRule): string {
  const payload = JSON.stringify({
    id: rule.id,
    label: normalizeLabel(rule.label),
    variable: rule.variable,
    unit: rule.unit,
    domain: [DOMAIN_MIN, DOMAIN_MAX],
    operator: rule.operator,
    threshold: rule.threshold
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

/**
 * Exact canonical rule digest used for optimistic concurrency / stale-submission detection.
 */
export function computeRuleDigest(rule: ParsedRule): string {
  const payload = JSON.stringify({
    id: rule.id,
    label: rule.label.trim().replace(/\s+/g, ' '),
    variable: rule.variable,
    unit: rule.unit,
    operator: rule.operator,
    threshold: rule.threshold
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

export function toStoredRuleSnapshot(rule: ParsedRule): StoredRuleSnapshot {
  return {
    id: rule.id,
    label: rule.label.trim().replace(/\s+/g, ' '),
    variable: rule.variable,
    unit: rule.unit,
    operator: rule.operator,
    threshold: rule.threshold,
    rawExpression: canonicalExpression(rule),
    semanticFingerprint: computeSemanticFingerprint(rule),
    ruleDigest: computeRuleDigest(rule)
  };
}

export function snapshotToParsedRule(snapshot: StoredRuleSnapshot): ParsedRule {
  return {
    id: snapshot.id,
    label: snapshot.label,
    variable: snapshot.variable,
    unit: snapshot.unit,
    operator: snapshot.operator,
    threshold: snapshot.threshold,
    rawExpression: snapshot.rawExpression,
    rawLine: `${snapshot.id} | ${snapshot.label} | ${snapshot.rawExpression}`,
    lineNumber: 0
  };
}

export function sanitizeEvidenceRef(ref: string): string {
  if (typeof ref !== 'string') {
    throw new Error('Evidence reference is required.');
  }
  const trimmed = ref.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    throw new Error('Evidence reference cannot be empty.');
  }
  if (trimmed.length > MAX_EVIDENCE_REF_LENGTH) {
    throw new Error(`Evidence reference must be at most ${MAX_EVIDENCE_REF_LENGTH} characters.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('Evidence reference contains invalid control characters.');
  }
  return trimmed;
}

export function validateExampleObservation(
  rule: ParsedRule,
  input: number,
  observedResult: boolean,
  evidenceRef: string,
  observedAt: string,
  ruleRevision: string,
  id: string,
  synthetic = false
): RuleExample {
  if (!Number.isInteger(input) || input < DOMAIN_MIN || input > DOMAIN_MAX) {
    throw new Error(`Input must be a whole number between ${DOMAIN_MIN} and ${DOMAIN_MAX}.`);
  }
  const cleanRef = sanitizeEvidenceRef(evidenceRef);
  return {
    id,
    input,
    observedResult,
    evidenceRef: cleanRef,
    observedAt,
    ruleRevision,
    synthetic,
    ruleDigest: computeRuleDigest(rule)
  };
}

export function computeDirectionCoverage(
  currentRule: ParsedRule,
  comparison: ComparisonResult,
  candidateChecks: RuleExample[]
): DirectionCoverageStatus {
  const requiredDirections: Array<'falseToTrue' | 'trueToFalse'> = [];
  if (comparison.witnessesByDirection.falseToTrue) {
    requiredDirections.push('falseToTrue');
  }
  if (comparison.witnessesByDirection.trueToFalse) {
    requiredDirections.push('trueToFalse');
  }

  const latestByInput = new Map<number, RuleExample>();
  for (const check of candidateChecks) {
    if (check.observedResult !== null && check.ruleDigest === computeRuleDigest(currentRule)) {
      latestByInput.set(check.input, check);
    }
  }

  let hasMismatch = false;
  const satisfiedSet = new Set<'falseToTrue' | 'trueToFalse'>();

  for (const check of latestByInput.values()) {
    const expected = evaluateRule(currentRule, check.input);
    if (check.observedResult !== expected) {
      hasMismatch = true;
      continue;
    }
    for (const interval of comparison.intervals) {
      if (check.input >= interval.start && check.input <= interval.end) {
        if (!interval.oldResult && interval.newResult) {
          satisfiedSet.add('falseToTrue');
        } else if (interval.oldResult && !interval.newResult) {
          satisfiedSet.add('trueToFalse');
        }
      }
    }
  }

  const satisfiedDirections = requiredDirections.filter((d) => satisfiedSet.has(d));
  const missingDirections = requiredDirections.filter((d) => !satisfiedSet.has(d));

  return {
    requiredDirections,
    satisfiedDirections,
    missingDirections,
    hasMismatch,
    readyToRebaseline: !hasMismatch && missingDirections.length === 0 && requiredDirections.length > 0
  };
}

export function evaluateRuleReview(
  currentRule: ParsedRule | null,
  storedRevision: StoredRuleRevision | null,
  options: { unavailable?: boolean } = {}
): RuleReviewView {
  if (options.unavailable) {
    return {
      ruleId: currentRule?.id ?? storedRevision?.ruleId ?? 'UNKNOWN',
      status: 'Unavailable',
      currentRule,
      currentDigest: currentRule ? computeRuleDigest(currentRule) : null,
      currentFingerprint: currentRule ? computeSemanticFingerprint(currentRule) : null,
      storedRevision,
      isEquivalentExpression: false,
      equivalenceNote: null,
      comparison: null,
      replay: null,
      testCard: null,
      directionCoverage: null
    };
  }

  if (!currentRule && storedRevision) {
    return {
      ruleId: storedRevision.ruleId,
      status: 'Removed',
      currentRule: null,
      currentDigest: null,
      currentFingerprint: null,
      storedRevision,
      isEquivalentExpression: false,
      equivalenceNote: null,
      comparison: null,
      replay: null,
      testCard: null,
      directionCoverage: null
    };
  }

  if (!currentRule) {
    throw new Error('evaluateRuleReview requires either currentRule or storedRevision.');
  }

  const currentDigest = computeRuleDigest(currentRule);
  const currentFingerprint = computeSemanticFingerprint(currentRule);

  if (!storedRevision) {
    return {
      ruleId: currentRule.id,
      status: 'No baseline',
      currentRule,
      currentDigest,
      currentFingerprint,
      storedRevision: null,
      isEquivalentExpression: false,
      equivalenceNote: null,
      comparison: null,
      replay: null,
      testCard: null,
      directionCoverage: null
    };
  }

  const oldRule = snapshotToParsedRule(storedRevision.rule);
  const comparison = compareRules(oldRule, currentRule);

  if (comparison.status === 'meaning_changed') {
    return {
      ruleId: currentRule.id,
      status: 'Check meaning',
      currentRule,
      currentDigest,
      currentFingerprint,
      storedRevision,
      isEquivalentExpression: false,
      equivalenceNote: null,
      comparison,
      replay: null,
      testCard: null,
      directionCoverage: null
    };
  }

  if (comparison.status === 'equivalent') {
    const isTextuallyDifferent =
      canonicalExpression(oldRule) !== canonicalExpression(currentRule);
    return {
      ruleId: currentRule.id,
      status: storedRevision.unconfirmed ? 'Unavailable' : 'Reviewed',
      currentRule,
      currentDigest,
      currentFingerprint,
      storedRevision,
      isEquivalentExpression: isTextuallyDifferent,
      equivalenceNote: isTextuallyDifferent
        ? `Equivalent over ${DOMAIN_MIN}..${DOMAIN_MAX} to reviewed rule "${storedRevision.rule.rawExpression}".`
        : null,
      comparison,
      replay: replayEvidence(
        oldRule,
        currentRule,
        comparison,
        storedRevision.examples.slice(0, MAX_EXAMPLES_PER_RULE)
      ),
      testCard: generateTestCard(oldRule, currentRule, comparison),
      directionCoverage: null
    };
  }

  const replay = replayEvidence(
    oldRule,
    currentRule,
    comparison,
    storedRevision.examples.slice(0, MAX_EXAMPLES_PER_RULE)
  );
  const testCard = generateTestCard(oldRule, currentRule, comparison);
  const directionCoverage = computeDirectionCoverage(
    currentRule,
    comparison,
    storedRevision.candidateChecks
  );

  const status: ReviewStatusLabel =
    replay.distinguishingExamples.length > 0
      ? 'Changed · prior example catches it'
      : 'Changed · no saved example catches it';

  return {
    ruleId: currentRule.id,
    status,
    currentRule,
    currentDigest,
    currentFingerprint,
    storedRevision,
    isEquivalentExpression: false,
    equivalenceNote: null,
    comparison,
    replay,
    testCard,
    directionCoverage
  };
}
