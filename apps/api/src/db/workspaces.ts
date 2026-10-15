import { randomUUID } from "node:crypto";
import type { Workspace } from "@rag/contracts";
import { pool } from "./pool.js";

interface WorkspaceRow {
  id: string;
  name: string;
  description: string;
  created_at: Date;
  updated_at: Date;
  document_count: string;
  ready_count: string;
}

const columns = `
  w.id, w.name, w.description, w.created_at, w.updated_at,
  COALESCE(d.document_count, 0)::text AS document_count,
  COALESCE(d.ready_count, 0)::text AS ready_count
`;

const countJoin = `
  LEFT JOIN (
    SELECT workspace_id,
           COUNT(*) AS document_count,
           COUNT(*) FILTER (WHERE status = 'ready') AS ready_count
    FROM documents GROUP BY workspace_id
  ) d ON d.workspace_id = w.id
`;

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    documentCount: Number(row.document_count),
    readyCount: Number(row.ready_count),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * Workspaces are owned by the browser identity, same model as chat sessions.
 * The legacy empty owner is treated as a shared space so pre-existing rows keep working.
 */
export async function listWorkspaces(owner: string): Promise<Workspace[]> {
  const result = await pool.query<WorkspaceRow>(
    `SELECT ${columns} FROM workspaces w ${countJoin} WHERE w.owner = $1 ORDER BY w.created_at ASC`,
    [owner],
  );
  return result.rows.map(toWorkspace);
}

export async function getWorkspace(id: string, owner?: string): Promise<Workspace | null> {
  const result = await pool.query<WorkspaceRow>(
    owner === undefined
      ? `SELECT ${columns} FROM workspaces w ${countJoin} WHERE w.id = $1`
      : `SELECT ${columns} FROM workspaces w ${countJoin} WHERE w.id = $1 AND w.owner = $2`,
    owner === undefined ? [id] : [id, owner],
  );
  return result.rows[0] ? toWorkspace(result.rows[0]) : null;
}

/**
 * Every owner gets at least one knowledge base, so the UI never has to handle
 * a "pick a workspace first" dead end. Returns the existing one if present.
 */
export async function ensureDefaultWorkspace(owner: string): Promise<Workspace> {
  const existing = await listWorkspaces(owner);
  const [first] = existing;
  if (first) return first;

  const created = await pool.query<WorkspaceRow>(
    `INSERT INTO workspaces (id, owner, name, description) VALUES ($1, $2, $3, $4) RETURNING id, name, description, created_at, updated_at, '0'::text AS document_count, '0'::text AS ready_count`,
    [randomUUID(), owner, "默认知识库", ""],
  );
  const row = created.rows[0];
  if (!row) throw new Error("Failed to create the default workspace");
  return toWorkspace(row);
}

export async function createWorkspace(owner: string, name: string, description: string): Promise<Workspace> {
  const result = await pool.query<WorkspaceRow>(
    `INSERT INTO workspaces (id, owner, name, description) VALUES ($1, $2, $3, $4)
     RETURNING id, name, description, created_at, updated_at, '0'::text AS document_count, '0'::text AS ready_count`,
    [randomUUID(), owner, name, description],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Failed to create the workspace");
  return toWorkspace(row);
}

export async function updateWorkspace(
  id: string,
  owner: string,
  input: { name?: string; description?: string },
): Promise<Workspace | null> {
  const assignments: string[] = [`updated_at = NOW()`];
  const values: unknown[] = [id, owner];

  if (input.name !== undefined) {
    values.push(input.name);
    assignments.push(`name = $${values.length}`);
  }
  if (input.description !== undefined) {
    values.push(input.description);
    assignments.push(`description = $${values.length}`);
  }

  const updated = await pool.query(
    `UPDATE workspaces SET ${assignments.join(", ")} WHERE id = $1 AND owner = $2`,
    values,
  );
  return updated.rowCount ? await getWorkspace(id, owner) : null;
}

/** Documents cascade away in Postgres; vectors are cleaned up by the caller. */
export async function deleteWorkspace(id: string, owner: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM workspaces WHERE id = $1 AND owner = $2`, [id, owner]);
  return (result.rowCount ?? 0) > 0;
}

export async function workspaceExists(id: string, owner: string): Promise<boolean> {
  const result = await pool.query(`SELECT 1 FROM workspaces WHERE id = $1 AND owner = $2`, [id, owner]);
  return (result.rowCount ?? 0) > 0;
}
