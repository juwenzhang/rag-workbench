import type { Workspace } from "@rag/contracts";
import { ensureDefaultWorkspace, getWorkspace } from "../db/workspaces.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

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

/**
 * The knowledge base a request operates on. Clients always send one, but the API
 * stays usable without it by falling back to the owner's first workspace, which
 * is created on demand so there is never a "pick something first" dead end.
 */
export async function activeWorkspace(request: { headers: Record<string, unknown> }): Promise<Workspace> {
  const owner = ownerOf(request);
  const requested = requestedWorkspaceId(request);
  if (requested) {
    const workspace = await getWorkspace(requested, owner);
    if (workspace) return workspace;
  }
  return ensureDefaultWorkspace(owner);
}

/** Resolve an explicitly requested workspace, or null when absent or not owned. */
export async function ownedWorkspace(request: { headers: Record<string, unknown> }): Promise<Workspace | null> {
  const requested = requestedWorkspaceId(request);
  if (!requested) return null;
  return getWorkspace(requested, ownerOf(request));
}
