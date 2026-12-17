/** Keep request diagnostics out of Usage output without changing the underlying failure. */
import { HttpResponseError, RequestTimeoutError } from '../api/base-client.js';
import {
  GatewayBusinessError,
  GatewayEnvelopeError,
  GatewayShapeError,
} from '../api/request-adapter.js';
import { CliError, handleError, HandledError, networkError } from './errors.js';
import { EXIT_CODES } from './exit-codes.js';

// Direct fetch failures and the base client's network wrapper may lack routing fields.
function isConnectionFailure(error: Error): boolean {
  if (error instanceof TypeError) return error.message === 'fetch failed';
  return error.name === 'Error' && error.message.startsWith('Network request failed:');
}

function isTransportError(error: Error): boolean {
  if (error instanceof HttpResponseError || error instanceof RequestTimeoutError) return true;
  if (error instanceof CliError)
    return ['NETWORK_ERROR', 'SERVER_ERROR', 'RATE_LIMITED'].includes(error.code);
  return (
    isConnectionFailure(error) || (error.name === 'Error' && /^HTTP \d{3}:/.test(error.message))
  );
}

/**
 * Format a failed page request without hiding actionable page or business warnings.
 * @param failure Rejected page load.
 * @param page One-based page requested by the user.
 * @returns A message for the interactive table.
 */
export function usagePageError(failure: unknown, page: number): string {
  // Gateway messages can echo untrusted response data into the interactive frame.
  if (
    failure instanceof GatewayBusinessError ||
    failure instanceof GatewayEnvelopeError ||
    failure instanceof GatewayShapeError ||
    (failure instanceof Error && isTransportError(failure))
  )
    return `Error: Could not load page ${page}. Please try again later.`;
  return `Error: ${failure instanceof Error ? failure.message : String(failure)} (page ${page})`;
}

function requestMessage(error: Error): string {
  if (error instanceof RequestTimeoutError) return 'Request timed out. Please try again later.';
  if (error instanceof HttpResponseError) {
    if (error.status === 401) return 'Authentication required. Sign in and try again.';
    if (error.status === 403) return 'Access denied. Check your permissions and try again.';
    if (error.status === 429) return 'Too many requests. Please try again later.';
    return `Usage request failed (HTTP ${error.status}). Please try again later.`;
  }
  return 'Network error. Check your connection and try again.';
}

/**
 * Render a Usage query failure with its existing error code and exit status.
 * @param error Error caught by the command.
 * @param format Selected command output format.
 * @throws HandledError after output, or the existing sentinel for a partial result.
 */
export function handleUsageError(error: unknown, format: 'json' | 'table' | 'text'): never {
  if (error instanceof HandledError) throw error;
  if (error instanceof Error && error.name === 'AbortError')
    handleError(
      new CliError({
        code: 'USER_INTERRUPT',
        message: 'Usage query cancelled.',
        exitCode: 130,
      }),
      format,
    );
  // Usage scripts rely on exit_code even when a gateway supplies its own business code.
  if (!(error instanceof Error) || !isTransportError(error))
    handleError(error, format, { includeGatewayExitCode: true });

  // Forward only the routing fields. Both detail and the cause chain may contain response data.
  const message = requestMessage(error);
  if (error instanceof HttpResponseError && error.status === 401)
    handleError(
      new CliError({ code: 'AUTH_REQUIRED', message, exitCode: EXIT_CODES.AUTH_FAILURE }),
      format,
    );
  if (isConnectionFailure(error)) handleError(networkError(message), format);

  const safe = new Error(message);
  if ('exitCode' in error && typeof error.exitCode === 'number')
    Object.assign(safe, {
      exitCode: error.exitCode,
      code: 'code' in error ? error.code : undefined,
    });
  handleError(safe, format);
}
