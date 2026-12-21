export const DOMAIN_MIN = 0;
export const DOMAIN_MAX = 1_000_000;
export const MAX_RULES = 12;
export const MAX_LABEL_LENGTH = 80;
export const MAX_EXAMPLES_PER_RULE = 8;

export type Comparator = '<' | '<=' | '>' | '>=' | '==' | '!=';

export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}

export interface AdfDocument {
  type?: string;
  version?: number;
  content?: AdfNode[];
}

export interface ParsedRule {
  id: string;
  label: string;
  variable: string;
  unit: string;
  operator: Comparator;
  threshold: number;
  rawExpression: string;
  rawLine: string;
  lineNumber: number;
}

export type ParseIssueCode =
  | 'no_section'
  | 'missing_delimiter'
  | 'conflicting_section'
  | 'empty_section'
  | 'too_many_rules'
  | 'unsupported_adf'
  | 'link_mark'
  | 'duplicate_id'
  | 'malformed_row'
  | 'invalid_id'
  | 'invalid_label'
  | 'invalid_expression'
  | 'compound_expression'
  | 'invalid_number';

export interface ParseIssue {
  code: ParseIssueCode;
  lineNumber?: number;
  rawLine?: string;
  ruleId?: string;
  message: string;
  repair: string;
}

export interface ParseResult {
  status: 'empty' | 'ok' | 'invalid';
  hasSection: boolean;
  rules: ParsedRule[];
  issues: ParseIssue[];
  rawLines: string[];
}

export interface DiffInterval {
  start: number;
  end: number;
  count: number;
  firstInput: number;
  oldResult: boolean;
  newResult: boolean;
  adjacentStableInput: number | null;
  adjacentStableResult: boolean | null;
}

export interface ComparisonResult {
  ruleId: string;
  status: 'equivalent' | 'changed' | 'meaning_changed';
  meaningMismatchReason?: string;
  oldExpression: string;
  newExpression: string;
  intervals: DiffInterval[];
  totalChanged: number;
  smallestWitness: DiffInterval | null;
  witnessesByDirection: {
    falseToTrue: DiffInterval | null;
    trueToFalse: DiffInterval | null;
  };
  domainScope: {
    min: number;
    max: number;
  };
}

export interface RuleExample {
  id: string;
  input: number;
  observedResult: boolean | null;
  evidenceRef: string;
  observedAt: string;
  ruleRevision: string;
  ruleDigest?: string;
  synthetic?: boolean;
}

export interface ReplayedExample {
  example: RuleExample;
  oldExpected: boolean;
  newExpected: boolean;
  matchesOld: boolean | null;
  matchesNew: boolean | null;
  distinguishes: boolean;
  status: 'distinguishes' | 'compatible_with_both' | 'unknown_observation' | 'mismatch_with_old';
}

export interface IntervalCoverage {
  interval: DiffInterval;
  covered: boolean;
  coveringInputs: number[];
}

export interface ReplaySummary {
  ruleId: string;
  replayedExamples: ReplayedExample[];
  distinguishingExamples: ReplayedExample[];
  compatibleExamples: ReplayedExample[];
  unknownExamples: ReplayedExample[];
  contradictoryInputs: number[];
  hasMismatch: boolean;
  intervalCoverage: IntervalCoverage[];
  untestedIntervals: DiffInterval[];
  gapStatus: 'covered' | 'gap' | 'no_change';
}

export interface TestVectorCase {
  kind: 'witness' | 'control';
  ruleId: string;
  label: string;
  variable: string;
  unit: string;
  input: number;
  previousExpectation: boolean;
  newExpectation: boolean;
  reason: string;
}

export interface GeneratedTestCard {
  ruleId: string;
  variable: string;
  unit: string;
  hasDistinguishingInput: boolean;
  primaryCase: TestVectorCase | null;
  controlCases: TestVectorCase[];
  givenWhenThen: string;
  jsonVector: {
    version: '1.0';
    ruleId: string;
    variable: string;
    unit: string;
    oldExpression: string;
    newExpression: string;
    cases: TestVectorCase[];
  };
}
