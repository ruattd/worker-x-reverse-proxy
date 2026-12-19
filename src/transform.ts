import { ProxyError } from "./http";
import type { JsonObject } from "./x-client";

export interface NormalizedUser {
  id: string;
  username: string;
  name: string | null;
  bio: string | null;
  location: string | null;
  url: string | null;
  profile_image_url: string | null;
  banner_url: string | null;
  created_at: string | null;
  verified: boolean | null;
  verified_type: string | null;
  protected: boolean | null;
  public_metrics: {
    followers_count: number | null;
    following_count: number | null;
    post_count: number | null;
    media_post_count: number | null;
    likes_given_count: number | null;
  };
}

export interface TweetAuthor {
  id: string;
  username: string;
  name: string | null;
  profile_image_url: string | null;
}

export interface NormalizedTweet {
  id: string;
  text: string;
  created_at: string | null;
  lang: string | null;
  permalink: string | null;
  author: TweetAuthor | null;
  in_reply_to_tweet_id: string | null;
  in_reply_to_user_id: string | null;
  quoted_tweet: NormalizedTweet | null;
  is_pinned: boolean;
  metrics: {
    like_count: number | null;
    reply_count: number | null;
    repost_count: number | null;
    quote_count: number | null;
    bookmark_count: number | null;
    view_count: number | null;
  };
  entities: {
    urls: Array<{ url: string | null; expanded_url: string | null; display_url: string | null }>;
    mentions: Array<{ id: string | null; username: string | null }>;
    hashtags: Array<{ tag: string | null }>;
    cashtags: Array<{ tag: string | null }>;
  };
  media: Array<{
    id: string | null;
    type: string | null;
    url: string | null;
    expanded_url: string | null;
    alt_text: string | null;
    width: number | null;
    height: number | null;
    duration_ms: number | null;
    variants: Array<{ content_type: string | null; url: string | null; bitrate: number | null }>;
  }>;
}

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function objects(value: unknown): JsonObject[] {
  return Array.isArray(value)
    ? value.map(object).filter((item): item is JsonObject => item !== undefined)
    : [];
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * X Web's user-generated text is HTML-escaped (e.g. `Docs &amp; packages`).
 * Decode standard named and numeric character references in one pass so a
 * returned URL or text does not get decoded twice (and `&amp;lt;` stays `&lt;`).
 */
export function decodeHtmlEntities(value: string): string {
  const named: Readonly<Record<string, string>> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  };
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/gi, (match, body: string) => {
    if (body[0] !== "#") return named[body.toLowerCase()] ?? match;
    const hex = body[1] === "x" || body[1] === "X";
    const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return match;
    }
    return String.fromCodePoint(codePoint);
  });
}

/** Decode a human-readable upstream string while preserving null for absence. */
function friendlyText(value: unknown): string | null {
  return typeof value === "string" ? decodeHtmlEntities(value) : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?[0-9]+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isoFromMsOrString(ms: unknown, text: unknown): string | null {
  const numeric = num(ms);
  if (numeric !== null) {
    const date = new Date(numeric);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const raw = str(text);
  if (raw) {
    const timestamp = Date.parse(raw);
    if (!Number.isNaN(timestamp)) return new Date(timestamp).toISOString();
  }
  return null;
}

function upstreamShapeError(operation: string, requestId: string | undefined): ProxyError {
  return new ProxyError(
    502,
    "upstream_invalid_response",
    `X's guest response for "${operation}" did not match the expected shape; its internal schema may have changed.`,
    { requestId },
  );
}

/**
 * Turn the guest UserByScreenName payload into a compact, stable profile.
 * Numeric metrics are counts X reports for the public profile, not live
 * guarantees. Missing fields stay null rather than being invented.
 */
export function normalizeUserProfile(
  body: JsonObject,
  requestId?: string,
): NormalizedUser {
  const data = object(body.data);
  // The current embedded profile query returns data.user.result.
  // Keep compatibility with X's other user envelope for additive endpoints.
  const raw =
    object(object(data?.user)?.result) ??
    object(object(object(data?.user_result_by_screen_name)?.result)?.user) ??
    object(object(data?.user_result_by_screen_name)?.result);
  if (!raw) {
    if (Object.keys(data ?? {}).length === 0) {
      throw new ProxyError(404, "user_not_found", "X could not find a public user with that username.", {
        requestId,
      });
    }
    throw upstreamShapeError("UserByScreenName", requestId);
  }
  if (raw.__typename === "UserUnavailable") {
    throw new ProxyError(404, "user_not_found", "X could not find an available public user with that username.", {
      requestId,
    });
  }
  if (raw.__typename !== "User") throw upstreamShapeError("UserByScreenName", requestId);

  const core: JsonObject = object(raw.core) ?? {};
  const legacy: JsonObject = object(raw.legacy) ?? {};
  const id = str(raw.rest_id) ?? str(legacy.id_str);
  const username = str(core.screen_name) ?? str(raw.username) ?? str(legacy.screen_name);
  if (!id || !username) throw upstreamShapeError("UserByScreenName", requestId);

  const bio = object(raw.profile_bio);
  const relationship: JsonObject = object(raw.relationship_counts) ?? {};
  const postCounts: JsonObject = object(raw.tweet_counts) ?? {};
  const actionCounts: JsonObject = object(raw.action_counts) ?? {};
  const verification = object(raw.verification);
  const website = object(raw.website);
  const location = object(raw.location);
  const avatar = object(raw.avatar);
  const banner = object(raw.banner);
  const privacy = object(raw.privacy);
  const verifiedValues = [bool(raw.is_blue_verified), bool(verification?.verified)];
  const verified = verifiedValues.includes(true) ? true : verifiedValues.includes(false) ? false : null;
  const entities: JsonObject = object(raw.entities) ?? object(legacy.entities) ?? {};
  const bioEntities = object(bio?.entities);
  const expandedWebsite =
    str(objects(object(bioEntities?.url)?.urls)[0]?.expanded_url) ??
    str(objects(object(entities.url)?.urls)[0]?.expanded_url) ??
    str(website?.url) ??
    str(legacy.url);

  return {
    id,
    username,
    name: friendlyText(core.name) ?? friendlyText(raw.name) ?? friendlyText(legacy.name),
    bio: friendlyText(bio?.description) ?? friendlyText(legacy.description),
    location: friendlyText(location?.location) ?? friendlyText(raw.location) ?? friendlyText(legacy.location),
    url: friendlyText(expandedWebsite),
    profile_image_url: friendlyText(avatar?.image_url) ?? friendlyText(legacy.profile_image_url_https),
    banner_url: friendlyText(banner?.image_url),
    created_at: isoFromMsOrString(core.created_at_ms, core.created_at),
    verified,
    verified_type: str(verification?.verified_type) ?? str(raw.verified_type),
    protected: bool(privacy?.protected) ?? bool(raw.protected) ?? bool(legacy.protected),
    public_metrics: {
      followers_count: num(relationship.followers) ?? num(legacy.followers_count),
      following_count: num(relationship.following) ?? num(legacy.friends_count),
      post_count: num(postCounts.tweets) ?? num(legacy.statuses_count),
      media_post_count: num(postCounts.media_tweets),
      likes_given_count: num(actionCounts.favorites_count) ?? num(legacy.favourites_count),
    },
  };
}

/** Internal core normalized post shape; result may be wrapped in .tweet. */
function unwrapTweet(rawValue: unknown): JsonObject | undefined {
  const raw = object(rawValue);
  if (!raw) return undefined;
  const nested = object(raw.tweet);
  return nested?.rest_id ? nested : raw;
}

function normalizeAuthor(raw: JsonObject): TweetAuthor | null {
  const userResults = object(object(raw.core)?.user_results);
  const user = object(userResults?.result);
  if (!user) return null;
  const core = object(user.core);
  const avatar = object(user.avatar);
  const id = str(user.rest_id) ?? str(userResults?.rest_id);
  const username = str(core?.screen_name);
  if (!id || !username) return null;
  return {
    id,
    username,
    name: friendlyText(core?.name),
    profile_image_url: friendlyText(avatar?.image_url),
  };
}

/**
 * Normalize the new X Web payload shape. The old guest-only timeline endpoint
 * uses `details`/`counts`/`media_entities2`, not the official API's legacy
 * fields. We deliberately expose a documented stable shape of our own.
 */
export function normalizeTweet(
  rawValue: unknown,
  options: { isPinned?: boolean; depth?: number } = {},
): NormalizedTweet | null {
  const raw = unwrapTweet(rawValue);
  if (!raw) return null;
  const id = str(raw.rest_id);
  if (!id || raw.__typename === "TweetTombstone" || raw.__typename === "TweetUnavailable") return null;
  const details: JsonObject = object(raw.details) ?? {};
  const legacy: JsonObject = object(raw.legacy) ?? {};
  const legacyEntities: JsonObject = object(legacy.entities) ?? {};
  const core = object(raw.core);
  const note = object(object(object(raw.note_tweet)?.note_tweet_results)?.result);
  const text =
    str(note?.text) ??
    str(details.full_text) ??
    str(raw.full_text) ??
    str(legacy.full_text) ??
    str(legacy.text) ??
    str(raw.text);
  if (text === null) return null;

  const author = normalizeAuthor(raw);
  const counts: JsonObject = object(raw.counts) ?? {};
  const metrics = object(raw.public_metrics) ?? counts;
  const rawUrls = objects(raw.url_entities ?? legacyEntities.urls);
  const rawMentions = objects(raw.mention_entities ?? legacyEntities.user_mentions);
  const rawHashtags = objects(details.hashtag_entities ?? raw.hashtag_entities ?? legacyEntities.hashtags);
  const rawCashtags = objects(details.cashtag_entities ?? raw.cashtag_entities ?? legacyEntities.symbols);
  const extendedEntities = object(raw.extended_entities);
  const rawMedia = objects(raw.media_entities2 ?? extendedEntities?.media ?? legacyEntities.media);
  const depth = options.depth ?? 0;

  const quotedRaw = object(object(raw.quoted_tweet_results)?.result) ?? object(object(raw.quoted_status_result)?.result);
  const quoted = depth < 2 && quotedRaw ? normalizeTweet(quotedRaw, { depth: depth + 1 }) : null;
  const replyTo = object(raw.reply_to_results);
  const replyToUser = object(raw.reply_to_user_results);
  const createdAt = isoFromMsOrString(details.created_at_ms, core?.created_at) ??
    isoFromMsOrString(undefined, str(raw.created_at) ?? str(legacy.created_at));
  const views = object(raw.views);

  return {
    id,
    text: decodeHtmlEntities(text),
    created_at: createdAt,
    lang: str(legacy.lang) ?? str(raw.lang),
    permalink: author ? `https://x.com/${author.username}/status/${id}` : null,
    author,
    in_reply_to_tweet_id: str(replyTo?.rest_id) ?? str(legacy.in_reply_to_status_id_str) ?? str(raw.in_reply_to_tweet_id),
    in_reply_to_user_id: str(replyToUser?.rest_id) ?? str(legacy.in_reply_to_user_id_str) ?? str(raw.in_reply_to_user_id),
    quoted_tweet: quoted,
    is_pinned: options.isPinned === true,
    metrics: {
      like_count: num(metrics.favorite_count) ?? num(metrics.like_count),
      reply_count: num(metrics.reply_count),
      repost_count: num(metrics.retweet_count) ?? num(metrics.repost_count),
      quote_count: num(metrics.quote_count),
      bookmark_count: num(metrics.bookmark_count),
      view_count: num(views?.count) ?? num(metrics.impression_count),
    },
    entities: {
      urls: rawUrls.map((item) => ({
        url: friendlyText(item.url),
        expanded_url: friendlyText(item.expanded_url),
        display_url: friendlyText(item.display_url),
      })),
      mentions: rawMentions.map((item) => ({
        id: str(item.id_str) ?? str(item.id),
        username: str(item.screen_name) ?? str(item.username),
      })),
      hashtags: rawHashtags.map((item) => ({
        tag: friendlyText(item.text) ?? friendlyText(item.tag) ?? friendlyText(item.hashtag),
      })),
      cashtags: rawCashtags.map((item) => ({
        tag: friendlyText(item.text) ?? friendlyText(item.taxonomy) ?? friendlyText(item.cashtag),
      })),
    },
    media: rawMedia.map((item) => {
      const info: JsonObject = object(item.video_info) ?? {};
      const size: JsonObject = object(item.original_info) ?? {};
      return {
        id: str(item.id_str) ?? str(item.media_key),
        type: str(item.type),
        url: friendlyText(item.media_url_https) ?? friendlyText(item.url) ?? friendlyText(item.preview_image_url),
        expanded_url: friendlyText(item.expanded_url),
        alt_text: friendlyText(item.ext_alt_text) ?? friendlyText(item.alt_text),
        width: num(size.width) ?? num(item.width),
        height: num(size.height) ?? num(item.height),
        duration_ms: num(info.duration_millis) ?? num(item.duration_ms),
        variants: objects(info.variants ?? item.variants).map((variant) => ({
          content_type: str(variant.content_type),
          url: friendlyText(variant.url),
          bitrate: num(variant.bitrate),
        })),
      };
    }),
  };
}

/** Read a TimelineTweet from a content item; ignore cursors and modules. */
function tweetFromItemContent(itemContentValue: unknown, isPinned: boolean): NormalizedTweet | null {
  const item = object(itemContentValue);
  if (!item || item.__typename !== "TimelineTweet" || object(item.promotedMetadata)) return null;
  const result = object(item.tweet_results)?.result;
  return normalizeTweet(result, { isPinned });
}

function addUnique(items: NormalizedTweet[], seen: Set<string>, tweet: NormalizedTweet | null): void {
  if (tweet && !seen.has(tweet.id)) {
    seen.add(tweet.id);
    items.push(tweet);
  }
}

function timelineInstructions(body: JsonObject, path: readonly string[]): {
  instructions: unknown[];
  result?: JsonObject;
} {
  let current: unknown = body;
  for (const part of path) current = object(current)?.[part];
  const timeline = object(current);
  const result = object(object(object(body.data)?.user_result_by_screen_name)?.result);
  return { instructions: objects(timeline?.instructions), result };
}

export interface TimelinePage {
  tweets: NormalizedTweet[];
  meta: {
    result_count: number;
    requested_limit: number | null;
    pinned_count: number;
    complete_history: false;
  };
}

/**
 * Normalize only the posts tab operation. Upstream guest responses typically
 * contain a pinned entry plus a small first page; absence of a cursor here is
 * intentionally surfaced as complete_history:false, not as "no more posts".
 */
export function normalizeUserTweets(
  body: JsonObject,
  limit: number | null,
  requestId?: string,
): TimelinePage {
  const { instructions, result } = timelineInstructions(body, [
    "data",
    "user_result_by_screen_name",
    "result",
    "profile_user_originals_timeline",
    "timeline",
  ]);
  if (!result) {
    if (Object.keys(object(body.data) ?? {}).length === 0) {
      throw new ProxyError(404, "user_not_found", "X could not find a public user with that username.", { requestId });
    }
    throw upstreamShapeError("UserOriginalsTimeline", requestId);
  }
  if (result.__typename !== "User" || instructions.length === 0) {
    if (result.__typename === "UserUnavailable") {
      throw new ProxyError(404, "user_not_found", "X could not find an available public user with that username.", { requestId });
    }
    throw upstreamShapeError("UserOriginalsTimeline", requestId);
  }

  const tweets: NormalizedTweet[] = [];
  const seen = new Set<string>();
  for (const rawInstruction of instructions) {
    const instruction = object(rawInstruction);
    if (!instruction) continue;
    if (instruction.__typename === "TimelinePinEntry") {
      const entry = object(instruction.entry);
      addUnique(tweets, seen, tweetFromItemContent(object(entry?.content)?.itemContent, true));
    } else if (instruction.__typename === "TimelineAddEntries") {
      for (const rawEntry of objects(instruction.entries)) {
        const entry = object(rawEntry);
        const content = object(entry?.content);
        const item = tweetFromItemContent(content?.itemContent, false);
        if (item) {
          addUnique(tweets, seen, item);
          continue;
        }
        // Defensive support for modules if X moves a post into a module.
        for (const moduleItem of objects(content?.items)) {
          addUnique(tweets, seen, tweetFromItemContent(object(moduleItem.item)?.itemContent, false));
        }
      }
    }
  }
  const selected = limit === null ? tweets : tweets.slice(0, limit);
  return {
    tweets: selected,
    meta: {
      result_count: selected.length,
      requested_limit: limit,
      pinned_count: selected.filter((tweet) => tweet.is_pinned).length,
      complete_history: false,
    },
  };
}

export interface TweetThread {
  tweet: NormalizedTweet;
  replies: NormalizedTweet[];
}

/** Walk focal and conversation module entries in TweetDetail instructions. */
export function normalizeTweetDetail(
  body: JsonObject,
  focalTweetId: string,
  requestId?: string,
): TweetThread {
  const { instructions } = timelineInstructions(body, [
    "data",
    "threaded_conversation_with_injections_v2",
  ]);
  const tweets: NormalizedTweet[] = [];
  const seen = new Set<string>();
  const visitContent = (contentValue: unknown): void => {
    const content = object(contentValue);
    if (!content) return;
    const direct = tweetFromItemContent(content.itemContent, false);
    if (direct) {
      addUnique(tweets, seen, direct);
      return;
    }
    // A conversation module contains several items. Its nested item may
    // itself be a module, so recurse on content-shaped objects only.
    for (const moduleItem of objects(content.items)) {
      const item = object(moduleItem.item);
      const itemContent = object(item?.itemContent);
      addUnique(tweets, seen, tweetFromItemContent(itemContent, false));
      if (itemContent?.items) visitContent(itemContent);
    }
    if (content.content) visitContent(content.content);
  };
  for (const rawInstruction of instructions) {
    const instruction = object(rawInstruction);
    if (!instruction) continue;
    for (const rawEntry of objects(instruction.entries)) {
      visitContent(object(rawEntry)?.content);
    }
    if (instruction.__typename === "TimelinePinEntry") visitContent(object(instruction.entry)?.content);
  }
  const focal = tweets.find((tweet) => tweet.id === focalTweetId);
  if (!focal) {
    const upstreamErrors = objects(body.errors);
    if (Object.keys(object(body.data) ?? {}).length === 0 && upstreamErrors.length > 0) {
      // X returns HTTP 200 with errors/data:{} for some unavailable IDs or
      // restricted guest responses. It is still a not-found result for here.
      throw new ProxyError(404, "tweet_not_found", "X could not return that tweet for a guest session.", {
        requestId,
        upstream: { errors: upstreamErrors },
      });
    }
    if (instructions.length > 0) {
      throw new ProxyError(404, "tweet_not_found", "X could not find an available public tweet with that id.", { requestId });
    }
    throw upstreamShapeError("TweetDetail", requestId);
  }
  return { tweet: focal, replies: tweets.filter((tweet) => tweet.id !== focal.id) };
}
