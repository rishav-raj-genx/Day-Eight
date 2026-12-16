import { PolicyVersion, runDemonstrationPolicy } from './policy';

export interface ExportedCase {
  kind: 'witness' | 'control';
  ruleId: string;
  variable: string;
  unit: string;
  input: number;
  previousExpectation: boolean;
  newExpectation: boolean;
}

export interface ExportedVector {
  version: '1.0';
  ruleId: string;
  variable: string;
  unit: string;
  cases: ExportedCase[];
}

export interface CaseRunResult {
  kind: 'witness' | 'control';
  input: number;
  expectedNew: boolean;
  actual: boolean;
  passed: boolean;
}

export interface AdapterReport {
  serviceLabel: string;
  policyVersion: PolicyVersion;
  ruleId: string;
  allPassed: boolean;
  results: CaseRunResult[];
}

function validateExportedVector(raw: unknown): ExportedVector {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Vector must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== '1.0' || typeof obj.ruleId !== 'string' || !Array.isArray(obj.cases)) {
    throw new Error('Invalid test vector format.');
  }
  for (const c of obj.cases) {
    if (
      !c ||
      typeof c !== 'object' ||
      !Number.isInteger((c as ExportedCase).input) ||
      typeof (c as ExportedCase).newExpectation !== 'boolean'
    ) {
      throw new Error('Invalid test vector case.');
    }
  }
  return obj as unknown as ExportedVector;
}

/**
 * Fixed, validated test adapter: parses data-only JSON test vectors and runs them
 * against the local demonstration service. Never executes imported code.
 */
export function runVectorAgainstDemoService(
  vectorJson: string,
  policyVersion: PolicyVersion
): AdapterReport {
  const parsed = validateExportedVector(JSON.parse(vectorJson));
  const results: CaseRunResult[] = parsed.cases.map((c) => {
    const actual = runDemonstrationPolicy(policyVersion, c.input);
    return {
      kind: c.kind,
      input: c.input,
      expectedNew: c.newExpectation,
      actual,
      passed: actual === c.newExpectation
    };
  });

  return {
    serviceLabel: 'Demonstration refund-policy service (local, non-production)',
    policyVersion,
    ruleId: parsed.ruleId,
    allPassed: results.every((r) => r.passed),
    results
  };
}
