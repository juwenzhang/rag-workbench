/**
 * Errors the business layer is allowed to raise.
 *
 * Services never know about HTTP: they state *what went wrong* (`not_found`,
 * `conflict`, `too_large`…) and the route layer turns that into a status code and
 * the wire format. Without this, every route ends up re-implementing the same
 * "which status for which failure" table and they drift apart.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const invalid = (code: string, message: string): AppError => new AppError(400, code, message);
export const notFound = (code: string, message: string): AppError => new AppError(404, code, message);
export const conflict = (code: string, message: string): AppError => new AppError(409, code, message);
export const tooLarge = (code: string, message: string): AppError => new AppError(413, code, message);
export const unsupported = (code: string, message: string): AppError => new AppError(415, code, message);
export const unprocessable = (code: string, message: string): AppError => new AppError(422, code, message);
export const unavailable = (code: string, message: string): AppError => new AppError(503, code, message);
