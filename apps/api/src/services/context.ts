/**
 * What a service is allowed to know about its caller.
 *
 * Deliberately not a Fastify request: services must stay callable from a worker,
 * a script or a future gRPC/queue adapter without dragging the HTTP server in.
 */
export interface ServiceLogger {
  info(payload: unknown, message?: string): void;
  warn(payload: unknown, message?: string): void;
  error(payload: unknown, message?: string): void;
}

export interface ServiceContext {
  /** Identity that owns the data being touched. */
  owner: string;
  /** Knowledge base named by the client (`x-workspace-id`), if it named one. */
  requestedWorkspaceId: string | null;
  logger: ServiceLogger;
  /** Request id, reused as the trace id so logs and traces line up. */
  requestId: string;
  /**
   * Aborted when the caller goes away — tab closed, connection dropped. Long
   * running work checks it so a hung client cannot keep paying for tokens.
   */
  signal?: AbortSignal;
}
