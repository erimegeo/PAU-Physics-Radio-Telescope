/** User-facing messages for errors returned by the server and by the Rust commands. */

const UNREACHABLE = "Could not reach the server. Check your internet connection.";

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  originalError?: unknown;
};

function asObject(error: unknown): ErrorLike | null {
  return error !== null && typeof error === "object" ? (error as ErrorLike) : null;
}

function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  const message = asObject(error)?.message;
  return typeof message === "string" ? message : "";
}

/** True if the request did not reach the server (no connection, unresolved host). */
export function isNetworkError(error: unknown): boolean {
  const object = asObject(error);
  if (!object) return false;
  if (object.name === "AuthRetryableFetchError") return true;
  if (/failed to fetch|fetch failed|load failed|networkerror|network request failed/i.test(messageOf(error))) return true;
  return object.originalError !== undefined && isNetworkError(object.originalError);
}

const AUTH_MESSAGES: Record<string, string> = {
  // The account is derived from the code, so a wrong code and a missing account are indistinguishable.
  invalid_credentials: "Access code not recognized.",
  over_request_rate_limit: "Too many attempts. Wait a little and try again.",
  user_banned: "This account has been disabled. Contact the team admin.",
  session_expired: "Your session has expired. Sign in again.",
};

/** Errors during sign-in and sign-out. */
export function authErrorMessage(error: unknown): string {
  if (isNetworkError(error)) return UNREACHABLE;
  const code = asObject(error)?.code;
  if (typeof code === "string" && AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  const message = messageOf(error);
  return message ? `The action could not be completed: ${message}` : "The action could not be completed.";
}

/** Data, file and local command errors. */
export function describeError(error: unknown): string {
  // Rust commands return messages already formatted for display.
  if (typeof error === "string") return error || "Unknown error.";
  if (isNetworkError(error)) return UNREACHABLE;

  const object = asObject(error);
  const message = messageOf(error);
  const status = String(object?.statusCode ?? object?.status ?? "");

  if (object?.code === "PGRST301" || status === "401" || /jwt expired/i.test(message)) {
    return "Your session has expired. Sign in again.";
  }
  if (object?.code === "42501" || status === "403" || /row-level security/i.test(message)) {
    return "You do not have permission for this action.";
  }
  if (status === "413" || /maximum allowed size/i.test(message)) {
    return "The file is larger than the server accepts.";
  }
  return message || "Unknown error.";
}
