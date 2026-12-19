import { NeedsAuthenticationError } from '@forge/api';
import type { ResolverErrorPayload } from '../handlers/resolverContract';

export type ResolverErrorCode = ResolverErrorPayload['code'];

export class RightsServiceError extends Error {
  readonly code: ResolverErrorCode;
  readonly retryAfterSeconds?: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ResolverErrorCode,
    message: string,
    options?: {
      retryAfterSeconds?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = 'RightsServiceError';
    this.code = code;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.details = options?.details;
  }
}

/**
 * Detects Forge OAuth user-consent errors (NEEDS_AUTHENTICATION_ERR) across
 * @forge/api versions and wrapped error instances. Actions and resolvers MUST
 * preserve or rethrow these so Atlassian triggers the user consent banner.
 */
export function isNeedsAuthenticationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.includes('NEEDS_AUTHENTICATION_ERR');
  }
  if (err instanceof NeedsAuthenticationError) {
    return true;
  }
  const candidate = err as {
    name?: unknown;
    code?: unknown;
    errorCode?: unknown;
    message?: unknown;
    cause?: unknown;
  };
  if (
    candidate.name === 'NeedsAuthenticationError' ||
    candidate.code === 'NEEDS_AUTHENTICATION_ERR' ||
    candidate.errorCode === 'NEEDS_AUTHENTICATION_ERR'
  ) {
    return true;
  }
  if (typeof candidate.message === 'string' && candidate.message.includes('NEEDS_AUTHENTICATION_ERR')) {
    return true;
  }
  if (candidate.cause && candidate.cause !== err) {
    return isNeedsAuthenticationError(candidate.cause);
  }
  return false;
}

/**
 * Maps an error into the uniform ResolverErrorPayload envelope.
 * Never swallows NEEDS_AUTHENTICATION_ERR silently when callers expect rethrow.
 */
export function toResolverError(err: unknown): ResolverErrorPayload {
  if (isNeedsAuthenticationError(err)) {
    return {
      ok: false,
      code: 'NEEDS_AUTHENTICATION',
      message:
        'RightsWindow requires your Jira user authorization. Approve the Atlassian consent prompt in RightsWindow Studio and retry.',
    };
  }
  if (err instanceof RightsServiceError) {
    return {
      ok: false,
      code: err.code,
      message: err.message,
      ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
      ...(err.details !== undefined ? { details: err.details } : {}),
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    code: 'INTERNAL_ERROR',
    message: message || 'Unexpected RightsWindow backend error.',
  };
}
