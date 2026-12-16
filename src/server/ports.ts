import { AdfDocument } from '../domain/types';

export interface TrustedContext {
  installationId: string;
  environment: string;
  accountId: string;
  issueId: string;
  issueKey: string;
}

export type JiraIssueReadResult =
  | {
      status: 'ok';
      description: AdfDocument | null;
      updated: string | null;
    }
  | {
      status: 'consent_required' | 'no_access' | 'throttled' | 'network_error';
      retryAfter?: string | null;
      httpStatus?: number;
      message: string;
    };

export type JiraPermissionResult =
  | {
      status: 'ok';
      canEdit: boolean;
    }
  | {
      status: 'denied' | 'unknown';
      message: string;
    };

export interface JiraPort {
  readIssue(issueId: string): Promise<JiraIssueReadResult>;
  checkEditPermission(issueId: string): Promise<JiraPermissionResult>;
}

export interface KvsSetOptions {
  keyPolicy?: 'OVERRIDE' | 'FAIL_IF_EXISTS';
}

export interface KvsPort {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, options?: KvsSetOptions): Promise<void>;
}

export class KeyAlreadyExistsError extends Error {
  readonly code = 'KEY_ALREADY_EXISTS';

  constructor(key: string) {
    super(`Key already exists: ${key}`);
    this.name = 'KeyAlreadyExistsError';
  }
}

export class CapacityExceededError extends Error {
  readonly code = 'CAPACITY_EXCEEDED';

  constructor(message: string) {
    super(message);
    this.name = 'CapacityExceededError';
  }
}
