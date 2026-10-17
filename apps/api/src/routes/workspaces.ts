import { createWorkspaceSchema, updateWorkspaceSchema } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { addWorkspace, editWorkspace, listOwnedWorkspaces, removeWorkspace } from "../services/workspaces-service";
import { serviceContext } from "./context";
import { sendError, sendValidationError } from "./reply";

/** HTTP adapter for knowledge bases. Behaviour lives in the service. */
export async function registerWorkspaceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/workspaces", async (request) => listOwnedWorkspaces(serviceContext(request)));

  app.post("/api/workspaces", async (request, reply) => {
    const parsed = createWorkspaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, request, "invalid_workspace_request", parsed.error);

    try {
      const result = await addWorkspace(serviceContext(request), parsed.data);
      return reply.code(201).send(result);
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/workspaces/:id", async (request, reply) => {
    const parsed = updateWorkspaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, request, "invalid_workspace_request", parsed.error);

    // Only send what the client actually provided: an absent field means "leave it".
    const patch: { name?: string; description?: string } = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;

    try {
      return reply.send(await editWorkspace(serviceContext(request), request.params.id, patch));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/workspaces/:id", async (request, reply) => {
    try {
      await removeWorkspace(serviceContext(request), request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request, error);
    }
  });
}
