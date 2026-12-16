import type { AdfDocument } from '../domain/types';
import type { JiraIssueReadResult } from './ports';

/** Missing fields are an incomplete read, never proof that a requirement was removed.
 * Jira explicitly returns null for a genuinely empty description. */
export function decodeJiraIssue(data: unknown): JiraIssueReadResult {
  if (typeof data !== 'object' || data === null || !('fields' in data)) return incompleteRead();
  const fields = data.fields;
  if (typeof fields !== 'object' || fields === null || !('description' in fields) ||
      !('updated' in fields) || typeof fields.updated !== 'string') return incompleteRead();
  const description: unknown = fields.description;
  if (description !== null && (typeof description !== 'object' || !('type' in description) ||
      description.type !== 'doc' || !('version' in description) || description.version !== 1 ||
      !('content' in description) || !Array.isArray(description.content))) return incompleteRead();
  return { status: 'ok', description: description as AdfDocument | null, updated: fields.updated };
}

function incompleteRead(): JiraIssueReadResult {
  return { status: 'network_error', message: 'Jira returned incomplete issue fields. Comparison is unavailable; refresh after checking description access.' };
}
