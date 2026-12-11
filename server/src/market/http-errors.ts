import { STATUS_CODES } from "node:http";
import { errorCodes, type FastifyReply } from "fastify";
import { marketErrorMessages, type MarketError, type MarketErrorCode } from "./client.js";
import { UnsupportedCurrencies } from "./fiat.js";

const marketStatus: Record<MarketErrorCode, number> = {
  rate_limited: 429, budget_paused: 429, not_found: 404, no_candle: 404, bad_request: 400, upstream: 502, timeout: 504,
};

export function sendMarketError(reply: FastifyReply, error: MarketError) {
  const message = error instanceof UnsupportedCurrencies ? UnsupportedCurrencies.hint : marketErrorMessages[error.code];
  if (error.code === "budget_paused") reply.log.info({ event: "coingecko_budget_paused" }, message);
  return reply.code(marketStatus[error.code]).send({ error: error.code, message });
}

/** Preserve parser statuses without reflecting a submitted media type or treating provider errors as client input. */
export function sendBodyError(reply: FastifyReply, error: unknown) {
  let message: string;
  if (error instanceof errorCodes.FST_ERR_CTP_BODY_TOO_LARGE) {
    message = "Request body is too large.";
  } else if (error instanceof errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE) {
    message = "Send the request as JSON.";
  } else if (error instanceof errorCodes.FST_ERR_CTP_INVALID_CONTENT_LENGTH || error instanceof errorCodes.FST_ERR_CTP_EMPTY_JSON_BODY ||
      error instanceof errorCodes.FST_ERR_CTP_INVALID_JSON_BODY) {
    message = "Invalid request body.";
  } else {
    return;
  }
  const { code, statusCode = 400 } = error;
  return reply.code(statusCode).send({ statusCode, code, error: STATUS_CODES[statusCode], message });
}
