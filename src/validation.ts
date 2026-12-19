import { ProxyError } from "./http";

export type Operation = "getUser" | "getUserTweets" | "getTweet" | "getTweetReplies";
export type ValidatedQuery = { limit?: number };

/** X screen names: 1-20 ASCII letters, digits, or underscores. */
export const SCREEN_NAME_PATTERN = /^[A-Za-z0-9_]{1,20}$/;
const MAX_SIGNED_INT64 = 9223372036854775807n;

/**
 * Guest web queries reject IDs that overflow a signed 64-bit integer.
 * Validate that here so callers get a 400 rather than an opaque upstream error.
 */
export function isXId(value: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= MAX_SIGNED_INT64;
}

function invalidPath(parameter: string, message: string): ProxyError {
  return new ProxyError(400, "invalid_path", message, { parameter });
}

function invalidQuery(parameter: string, message: string): ProxyError {
  return new ProxyError(400, "invalid_query", message, { parameter });
}

export function decodePathPart(raw: string, parameter: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw invalidPath(parameter, `Path parameter "${parameter}" is not valid URL-encoded text.`);
  }
}

export function validateUsername(value: string): string {
  if (!SCREEN_NAME_PATTERN.test(value)) {
    throw invalidPath(
      "username",
      "Username must contain 1-20 ASCII letters, digits, or underscores (without a leading @).",
    );
  }
  return value;
}

export function validateTweetId(value: string): string {
  if (!isXId(value)) {
    throw invalidPath(
      "id",
      "Tweet id must be a positive decimal X post ID that fits in a signed 64-bit integer.",
    );
  }
  return value;
}

function parseLimit(name: string, value: string): number {
  if (!/^[1-9][0-9]{0,2}$/.test(value)) {
    throw invalidQuery(name, 'Query parameter "limit" must be an integer between 1 and 100.');
  }
  const limit = Number(value);
  if (limit < 1 || limit > 100) {
    throw invalidQuery(name, 'Query parameter "limit" must be an integer between 1 and 100.');
  }
  return limit;
}

/**
 * Only limit is exposed locally: X's guest timeline does not return a usable
 * continuation cursor. Reject unknown or repeated parameters instead of
 * silently ignoring them.
 */
export function validateQuery(operation: Operation, searchParams: URLSearchParams): ValidatedQuery {
  const validated: ValidatedQuery = {};
  const seen = new Set<string>();
  for (const [name, value] of searchParams) {
    if (seen.has(name)) {
      throw invalidQuery(name, `Query parameter "${name}" may only be provided once.`);
    }
    seen.add(name);
    if (name !== "limit" || operation !== "getUserTweets") {
      throw invalidQuery(name, `Unsupported query parameter "${name}" for this endpoint.`);
    }
    if (value.length === 0) {
      throw invalidQuery(name, 'Query parameter "limit" must not be empty.');
    }
    validated.limit = parseLimit(name, value);
  }
  return validated;
}
