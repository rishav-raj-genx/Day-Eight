import api, { route } from '@forge/api';
import kvs, { ForgeKvsAPIError } from '@forge/kvs';
import { AdfDocument } from '../domain/types';
import {
  JiraIssueReadResult,
  JiraPermissionResult,
  JiraPort,
  KeyAlreadyExistsError,
  KvsPort,
  KvsSetOptions,
  TrustedContext
} from './ports';

interface ForgeResolverRequestLike {
  context?: {
    accountId?: unknown;
    installContext?: unknown;
    environmentType?: unknown;
    environmentId?: unknown;
    extension?: {
      issue?: {
        id?: unknown;
        key?: unknown;
      };
    };
  };
}

export function extractTrustedContext(req: ForgeResolverRequestLike): TrustedContext | null {
  const ctx = req?.context;
  const accountId = typeof ctx?.accountId === 'string' ? ctx.accountId : '';
  const installationId = typeof ctx?.installContext === 'string' ? ctx.installContext : '';
  const environment =
    typeof ctx?.environmentType === 'string' && ctx.environmentType
      ? ctx.environmentType
      : typeof ctx?.environmentId === 'string' && ctx.environmentId
        ? ctx.environmentId
        : 'default';
  const issueId =
    typeof ctx?.extension?.issue?.id === 'string' ? ctx.extension.issue.id : '';
  const issueKey =
    typeof ctx?.extension?.issue?.key === 'string' ? ctx.extension.issue.key : '';

  if (!accountId || !installationId || !issueId || !issueKey) {
    return null;
  }

  return {
    installationId,
    environment,
    accountId,
    issueId,
    issueKey
  };
}

export class ForgeJiraAdapter implements JiraPort {
  async readIssue(issueId: string): Promise<JiraIssueReadResult> {
    try {
      const res = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${issueId}?fields=description,updated`);

      if (res.status === 401) {
        return {
          status: 'consent_required',
          message: 'Authorization is required to read this Jira issue.'
        };
      }
      if (res.status === 403 || res.status === 404) {
        return {
          status: 'no_access',
          message: 'You do not have permission to view this issue.'
        };
      }
      if (res.status === 429) {
        return {
          status: 'throttled',
          retryAfter: res.headers?.get?.('retry-after') || null,
          message: 'Jira rate limit reached. Retry shortly.'
        };
      }
      if (!res.ok) {
        return {
          status: 'network_error',
          httpStatus: res.status,
          message: `Jira returned HTTP ${res.status}.`
        };
      }

      const data = (await res.json()) as {
        fields?: {
          description?: AdfDocument | null;
          updated?: string | null;
        };
      };

      return {
        status: 'ok',
        description: data?.fields?.description ?? null,
        updated: data?.fields?.updated ?? null
      };
    } catch (err) {
      return {
        status: 'network_error',
        message: err instanceof Error ? err.message : 'Unable to reach Jira.'
      };
    }
  }

  async checkEditPermission(issueId: string): Promise<JiraPermissionResult> {
    try {
      const res = await api
        .asUser()
        .requestJira(route`/rest/api/3/mypermissions?issueId=${issueId}&permissions=EDIT_ISSUES`);

      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return {
          status: 'denied',
          message: 'Edit permission denied for this issue.'
        };
      }
      if (!res.ok) {
        return {
          status: 'unknown',
          message: `Permission check returned HTTP ${res.status}.`
        };
      }

      const data = (await res.json()) as {
        permissions?: {
          EDIT_ISSUES?: {
            havePermission?: boolean;
          };
        };
      };

      const canEdit = data?.permissions?.EDIT_ISSUES?.havePermission === true;
      return { status: 'ok', canEdit };
    } catch (err) {
      return {
        status: 'unknown',
        message: err instanceof Error ? err.message : 'Unable to verify edit permission.'
      };
    }
  }
}

export class ForgeKvsAdapter implements KvsPort {
  async get<T>(key: string): Promise<T | undefined> {
    return kvs.get<T>(key);
  }

  async set<T>(key: string, value: T, options?: KvsSetOptions): Promise<void> {
    try {
      if (options?.keyPolicy) {
        await kvs.set(key, value, { keyPolicy: options.keyPolicy });
      } else {
        await kvs.set(key, value);
      }
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        throw new KeyAlreadyExistsError(key);
      }
      throw err;
    }
  }
}

function isAlreadyExistsError(err: unknown): boolean {
  if (err instanceof ForgeKvsAPIError) {
    if (
      err.code === 'KEY_ALREADY_EXISTS' ||
      err.responseDetails?.status === 409 ||
      err.message.toLowerCase().includes('already exists')
    ) {
      return true;
    }
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes('already exists') || msg.includes('key_already_exists')) {
      return true;
    }
  }
  return false;
}
