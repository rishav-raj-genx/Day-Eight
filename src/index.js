import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { parseJiraDescription } from './domain/parse';

const resolver = new Resolver();

resolver.define('getIssueSummary', async (req) => {
  const issueCtx = req?.context?.extension?.issue;
  const issueId = issueCtx?.id;
  const issueKey = issueCtx?.key;

  if (!issueId || !issueKey) {
    return {
      status: 'no_context',
      message: 'Jira issue context is unavailable in this request.'
    };
  }

  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueId}?fields=description,updated`);

    if (res.status === 401) {
      return {
        status: 'consent_required',
        issueKey,
        message: 'Authorization is required to read this Jira issue.'
      };
    }
    if (res.status === 403 || res.status === 404) {
      return {
        status: 'no_access',
        issueKey,
        message: 'You do not have permission to view this issue.'
      };
    }
    if (res.status === 429) {
      return {
        status: 'throttled',
        issueKey,
        retryAfter: res.headers?.get?.('retry-after') || null,
        message: 'Jira rate limit reached. Retry shortly.'
      };
    }
    if (!res.ok) {
      return {
        status: 'network_error',
        issueKey,
        httpStatus: res.status,
        message: `Jira returned HTTP ${res.status}.`
      };
    }

    const data = await res.json();
    const fields = data?.fields || {};
    const description = fields.description || null;
    const updated = fields.updated || null;

    if (!description) {
      return {
        status: 'no_description',
        issueKey,
        updated,
        hasSection: false,
        rowCount: 0
      };
    }

    const parsed = parseJiraDescription(description);
    return {
      status: 'ok',
      issueKey,
      updated,
      hasSection: parsed.hasSection,
      rowCount: parsed.rules.length,
      parseStatus: parsed.status,
      rules: parsed.rules,
      issues: parsed.issues
    };
  } catch (err) {
    return {
      status: 'network_error',
      issueKey,
      message: err instanceof Error ? err.message : 'Unable to reach Jira.'
    };
  }
});

export const handler = resolver.getDefinitions();
