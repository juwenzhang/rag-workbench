import type { ServiceContext, ServiceLogger } from "../services/context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/**
 * Header parsing only. Resolving *which* knowledge base a request targets is a
 * business decision and lives in `services/workspaces-service.ts`; this file must
 * not reach for the database.
 */

/**
 * Browser identity. Each visitor owns their conversations and knowledge bases,
 * which is what makes one deployment usable by several people.
 */
export function ownerOf(request: { headers: Record<string, unknown> }): string {
  const header = request.headers["x-user-id"];
  return typeof header === "string" && header.trim() ? header.trim().slice(0, 120) : "anonymous";
}

/** Knowledge base selected by the client (`x-workspace-id`), when it sent one. */
export function requestedWorkspaceId(request: { headers: Record<string, unknown> }): string | null {
  const header = request.headers["x-workspace-id"];
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  return UUID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Adapts an incoming request to the shape the service layer understands. */
export function serviceContext(request: {
  headers: Record<string, unknown>;
  id: string;
  log: ServiceLogger;
}): ServiceContext {
  return {
    owner: ownerOf(request),
    requestedWorkspaceId: requestedWorkspaceId(request),
    logger: request.log,
    requestId: request.id,
  };
}
