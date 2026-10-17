import { invalid } from "./errors";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/**
 * Reject malformed identifiers before they reach Postgres.
 *
 * Without this a path segment like `/api/sessions/abc` becomes a database error
 * (`invalid input syntax for type uuid`) and surfaces as a 500 — a client mistake
 * reported as a server fault, with a stack trace attached.
 */
export function assertUuid(value: string, code: string, subject: string): void {
  if (!UUID_PATTERN.test(value)) throw invalid(code, `${subject} must be a UUID.`);
}
