import type { RuleReviewView } from '../domain/review';
import { type Comparator, MAX_LABEL_LENGTH } from '../domain/types';
import { evaluatePredicate } from '../domain/compare';

export const SAMPLE_BLOCK = 'Acceptance checks\nRET | Refund allowed | age_days <= 7\nSHIP | Free shipping | basket_cents >= 5000\nEnd checks';

export function authorRule(id: string, label: string, variable: string, operator: Comparator, threshold: string): string {
  const outcome = label.trim();
  if (outcome.length > MAX_LABEL_LENGTH) {
    throw new Error(`Use a label of at most ${MAX_LABEL_LENGTH} characters.`);
  }
  if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(id) || !/^[a-z][a-z0-9_]*$/.test(variable) ||
      !outcome || /[|\r\n]/.test(label) || !/^(0|[1-9][0-9]*)$/.test(threshold) || Number(threshold) > 1_000_000) {
    throw new Error('Use an uppercase ID, plain label, lowercase variable and whole threshold 0–1,000,000.');
  }
  return `${id} | ${outcome} | ${variable} ${operator} ${threshold}`;
}

export function reviewNote(view: RuleReviewView): string {
  return [
    `${view.ruleId}: ${view.status}`,
    `Previous: ${view.storedRevision?.rule.rawExpression ?? 'No baseline'}`,
    `Current: ${view.currentRule?.rawExpression ?? 'Unavailable'}`,
    view.testCard?.givenWhenThen ?? view.equivalenceNote ?? view.comparison?.meaningMismatchReason ?? 'Manual review required.',
    `Evidence: ${view.storedRevision?.evidenceRef ?? 'No observation yet'}`,
    `Last reviewed: ${view.storedRevision?.reviewedAt ?? 'Never'}`,
    'Specified binary behavior over whole inputs 0–1,000,000 only. Previously observed examples are not fresh test runs. Day Eight does not execute your application.'
  ].join('\n');
}

export interface RangeBand { decision: string; count: number; segment: string }
export function rangeBands(view: RuleReviewView): { min: number; max: number; bands: RangeBand[] } | null {
  const old = view.storedRevision?.rule;
  const current = view.currentRule;
  if (!old || !current || view.comparison?.status !== 'changed') return null;
  const points = [old.threshold, current.threshold, ...(view.storedRevision?.examples.map(example => example.input) ?? [])];
  const min = Math.max(0, Math.min(...points) - 1);
  const max = Math.min(1_000_000, Math.max(...points) + 1);
  const cuts = [...new Set([min, max + 1, old.threshold, old.threshold + 1,
    current.threshold, current.threshold + 1].filter(value => value >= min && value <= max + 1))].sort((a, b) => a - b);
  const bands: RangeBand[] = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const start = cuts[index];
    const end = cuts[index + 1] - 1;
    for (const [decision, rule] of [['Previous', old], ['Current', current]] as const) {
      bands.push({ decision, count: end - start + 1,
        segment: `${start}–${end}: ${evaluatePredicate(rule.operator, rule.threshold, start)}` });
    }
  }
  return { min, max, bands };
}

// A monotonically increasing ticket rejects a slower response after navigation or a newer refresh.
export class ResponseGate {
  private revision = 0;
  next(): number { return ++this.revision; }
  accepts(ticket: number): boolean { return ticket === this.revision; }
}
