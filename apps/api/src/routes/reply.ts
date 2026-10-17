import type { FastifyReply, FastifyRequest } from "fastify";
import type { ZodError } from "zod";
import { AppError } from "../services/errors";

/** The one failure shape this API speaks. */
interface ErrorBody {
  error: string;
  message: string;
  requestId: string;
}

/**
 * Turns a thrown error into a response.
 *
 * `AppError` carries its own status. Anything else is a bug or an infrastructure
 * failure the route cannot describe — `fallback` lets a route own the wording for
 * its own domain (a chat failure is not an upload failure), and when no fallback
 * is given the error is rethrown so the global handler logs it with a stack.
 */
export function sendError(
  reply: FastifyReply,
  request: FastifyRequest,
  error: unknown,
  fallback?: { statusCode: number; code: string; message: string },
): FastifyReply {
  const body: ErrorBody =
    error instanceof AppError
      ? { error: error.code, message: error.message, requestId: request.id }
      : fallback
        ? { error: fallback.code, message: fallback.message, requestId: request.id }
        : (() => {
            throw error;
          })();

  const statusCode = error instanceof AppError ? error.statusCode : (fallback?.statusCode ?? 500);
  return reply.code(statusCode).send(body);
}

/** 400 with every validation issue spelled out — one format for every endpoint. */
export function sendValidationError(
  reply: FastifyReply,
  request: FastifyRequest,
  code: string,
  error: ZodError,
): FastifyReply {
  return reply.code(400).send({
    error: code,
    message: error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    requestId: request.id,
  });
}
