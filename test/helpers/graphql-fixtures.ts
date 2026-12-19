/** Compact fixtures mirroring the shape of X Web's current guest payloads. */
export function profilePayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      user: {
        result: {
          __typename: "User",
          rest_id: "2244994945",
          core: { screen_name: "XDevelopers", name: "Developers", created_at: "Sat Dec 14 04:35:55 +0000 2013" },
          avatar: { image_url: "https://pbs.twimg.com/profile_images/1/normal.jpg" },
          banner: { image_url: "https://pbs.twimg.com/profile_banners/1/2" },
          profile_bio: {
            description: "The voice of X &amp; developers",
            entities: { url: { urls: [{ expanded_url: "https://docs.x.com/?a=1&amp;b=2" }] } },
          },
          location: { location: "Earth" },
          privacy: { protected: false },
          verification: { verified: false, verified_type: "Business" },
          is_blue_verified: true,
          relationship_counts: { followers: 42, following: 7 },
          tweet_counts: { tweets: 321, media_tweets: 21 },
          action_counts: { favorites_count: 99 },
          ...overrides,
        },
      },
    },
  };
}

export function rawTweet(overrides: Record<string, unknown> = {}) {
  return {
    __typename: "Tweet",
    rest_id: "100",
    core: {
      user_results: {
        result: {
          rest_id: "10",
          core: { screen_name: "alice", name: "Alice" },
          avatar: { image_url: "https://pbs.twimg.com/profile_images/10/normal.jpg" },
        },
      },
    },
    details: {
      full_text: "Hello @bob &lt;3",
      created_at_ms: 1765000000000,
      hashtag_entities: [{ indices: [0, 1], text: "hi" }],
      cashtag_entities: [],
    },
    counts: { favorite_count: 5, reply_count: 2, retweet_count: 1, quote_count: 0, bookmark_count: 3 },
    views: { count: "123" },
    legacy: { lang: "en", entities: {} },
    url_entities: [],
    mention_entities: [{ id_str: "20", screen_name: "bob" }],
    media_entities2: [],
    ...overrides,
  };
}

export function timelineItem(raw: unknown, entryId: string) {
  return {
    entry_id: entryId,
    content: {
      __typename: "TimelineTimelineItem",
      itemContent: { __typename: "TimelineTweet", tweet_results: { result: raw } },
    },
  };
}

export function timelinePayload(
  instructions: unknown[] = [
    { __typename: "TimelineClearCache" },
    { __typename: "TimelineAddEntries", entries: [timelineItem(rawTweet(), "tweet-100")] },
    { __typename: "TimelineTerminateTimeline", direction: "TopAndBottom" },
  ],
) {
  return {
    data: {
      user_result_by_screen_name: {
        id: "result-id",
        result: {
          __typename: "User",
          id: "VXNlcjoxMA==",
          rest_id: "10",
          profile_user_originals_timeline: { id: "timeline-id", timeline: { instructions } },
        },
      },
    },
  };
}

export const tweetA = rawTweet();
export const tweetB = rawTweet({
  rest_id: "200",
  details: { full_text: "Quoted parent", created_at_ms: 1765000100000 },
});
export const quotedTweet = rawTweet({
  rest_id: "300",
  details: { full_text: "Short quoted body", created_at_ms: 1765000200000 },
  note_tweet: { note_tweet_results: { result: { text: "The full note &amp; its detail" } } },
});
export const replyTweet = rawTweet({
  rest_id: "400",
  details: { full_text: "@alice Thanks!", created_at_ms: 1765000300000 },
  reply_to_results: { rest_id: "100" },
  reply_to_user_results: { rest_id: "10", result: { core: { screen_name: "alice" } } },
  mention_entities: [{ id_str: "10", screen_name: "alice" }],
});

export function detailPayload(entries: unknown[] = [timelineItem(tweetA, "tweet-100")]) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        id: "LoggedOutRepliesProduct-Timeline",
        instructions: [
          { __typename: "TimelineClearCache" },
          { __typename: "TimelineAddEntries", entries },
          { __typename: "TimelineTerminateTimeline", direction: "TopAndBottom" },
        ],
      },
    },
  };
}

export function replyModule(raw: unknown, entryId: string) {
  return {
    entry_id: entryId,
    content: {
      __typename: "TimelineTimelineModule",
      display_type: "VerticalConversation",
      items: [{ entry_id: `${entryId}-item`, item: { itemContent: { __typename: "TimelineTweet", tweet_results: { result: raw } } } }],
    },
  };
}
