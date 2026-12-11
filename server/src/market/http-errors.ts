import { errorCodes, type FastifyReply } from "fastify";
import { MarketError, type MarketErrorCode } from "./client.js";
import { UnsupportedCurrencies } from "./fiat.js";

const marketStatus: Record<MarketErrorCode, number> = {
  rate_limited: 429, not_found: 404, no_candle: 404, bad_request: 400, upstream: 502, timeout: 504,
};

export function sendMarketError(reply: FastifyReply, error: MarketError) {
  const message = error instanceof UnsupportedCurrencies ? UnsupportedCurrencies.hint : new MarketError(error.code).message;
  return reply.code(marketStatus[error.code]).send({ error: error.code, message });
}

/** Preserve parser statuses without reflecting a submitted media type or treating provider errors as client input. */
export function sendBodyError(reply: FastifyReply, error: unknown) {
  if (error instanceof errorCodes.FST_ERR_CTP_BODY_TOO_LARGE) {
    return reply.code(413).send({ error: "Request body is too large." });
  }
  if (error instanceof errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE) {
    return reply.code(415).send({ error: "Send the request as JSON." });
  }
  if (error instanceof errorCodes.FST_ERR_CTP_INVALID_CONTENT_LENGTH || error instanceof errorCodes.FST_ERR_CTP_EMPTY_JSON_BODY ||
      error instanceof errorCodes.FST_ERR_CTP_INVALID_JSON_BODY) {
    return reply.code(400).send({ error: "Invalid request body." });
  }
}
