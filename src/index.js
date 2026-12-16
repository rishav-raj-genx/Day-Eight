import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';

const resolver = new Resolver();

function extractTextFromNode(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text' && typeof node.text === 'string') {
    return node.text;
  }
  if (node.type === 'hardBreak') {
    return '\n';
  }
  if (Array.isArray(node.content)) {
    return node.content.map(extractTextFromNode).join('');
  }
  return '';
}

function collectLinesFromAdf(adf) {
  if (!adf || typeof adf !== 'object' || !Array.isArray(adf.content)) {
    return [];
  }
  const lines = [];
  for (const block of adf.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'paragraph' || block.type === 'heading') {
      const text = extractTextFromNode(block);
      for (const part of text.split('\n')) {
        lines.push(part.trim());
      }
    } else if (block.type === 'bulletList' || block.type === 'orderedList') {
      if (Array.isArray(block.content)) {
        for (const item of block.content) {
          const text = extractTextFromNode(item);
          for (const part of text.split('\n')) {
            lines.push(part.trim());
          }
        }
      }
    }
  }
  return lines.filter((line) => line.length > 0);
}

function countSupportedRows(descriptionAdf) {
  const lines = collectLinesFromAdf(descriptionAdf);
  const startIdx = lines.findIndex((l) => l.toLowerCase() === 'acceptance checks');
  if (startIdx === -1) return { hasSection: false, rowCount: 0 };
  const endIdx = lines.findIndex(
    (l, idx) => idx > startIdx && l.toLowerCase() === 'end checks'
  );
  if (endIdx === -1) return { hasSection: false, rowCount: 0 };
  const inner = lines.slice(startIdx + 1, endIdx);
  const validPattern = /^[A-Z][A-Z0-9_]{0,15}\s*\|\s*[^|]+\|\s*[a-z][a-z0-9_]*\s*(?:<=|>=|==|!=|<|>|≤|≥|≠)\s*(?:0|[1-9][0-9]{0,6})$/;
  const rowCount = inner.filter((line) => validPattern.test(line)).length;
  return { hasSection: true, rowCount };
}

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

    const { hasSection, rowCount } = countSupportedRows(description);
    return {
      status: 'ok',
      issueKey,
      updated,
      hasSection,
      rowCount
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
