import type { FastifyLoggerOptions, FastifyRequest } from "fastify";

export function httpLogger(stream?: FastifyLoggerOptions["stream"]) {
  const key = process.env.COINGECKO_API_KEY?.trim();
  const encoded = key && JSON.stringify(key).slice(1, -1);
  return {
    stream,
    serializers: {
      // The template identifies the handler without logging query strings, credentials or path parameters.
      req: (req: FastifyRequest) => ({ method: req.method, url: req.routeOptions?.url, remoteAddress: req.ip }),
    },
    redact: ["headers.authorization", "headers['x-cg-pro-api-key']", "['x-cg-pro-api-key']", "COINGECKO_API_KEY"],
    hooks: {
      // Runs after serializers, child bindings and message interpolation. A provider diagnostic
      // can carry a credential anywhere, including inside a stack or a property name.
      streamWrite: (line: string) => encoded && line.includes(encoded)
        ? '{"level":40,"msg":"Log entry contained a credential and was redacted"}\n'
        : line,
    },
  };
}

/** Startup faults and background tasks can report errors outside the request logger. */
export function logFault(label: string, error: unknown): void {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  const key = process.env.COINGECKO_API_KEY?.trim();
  const redact = (text: string) => key ? text.replaceAll(key, "[Redacted]") : text;
  console.error(JSON.stringify({ level: 50, event: redact(label), msg: redact(detail) }));
}
