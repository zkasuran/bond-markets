/** Fastify exposes these stable codes to the phone without including upstream error text. */
export class SeekerError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
  }
}
