export type CapabilityStatus = "available" | "unavailable";

export interface RestCapability {
  id: string;
  method: "GET";
  path: string;
  status: CapabilityStatus;
  summary: string;
  note: string;
}

/**
 * Declared guest capability matrix, verified against the live service on
 * 2026-12-19. The live test suite checks this matrix against real requests.
 * X can change guest access; update this list only together with those tests.
 */
export const REST_CAPABILITIES: readonly RestCapability[] = [
  {
    id: "user_profile",
    method: "GET",
    path: "/v1/users/:username",
    status: "available",
    summary: "公开账号资料",
    note: "通过 X 网页端访客 GraphQL 获取资料、简介、头像与可见的账号计数。",
  },
  {
    id: "user_tweets",
    method: "GET",
    path: "/v1/users/:username/tweets",
    status: "available",
    summary: "近期原创推文",
    note: "返回 X 当前给访客时间线的首批原创推文（通常只有数条），可能含置顶推文。可用 limit 限制条数；不保证完整历史或分页。",
  },
  {
    id: "tweet",
    method: "GET",
    path: "/v1/tweets/:id",
    status: "available",
    summary: "单条推文详情",
    note: "通过访客推文详情查询；回复、引用和媒体以访客实际返回为准。",
  },
  {
    id: "tweet_replies",
    method: "GET",
    path: "/v1/tweets/:id/replies",
    status: "available",
    summary: "单条推文的访客可见回复",
    note: "仅返回该推文详情中 X 给访客展示的回复子集，不保证全部回复，也不支持翻页。",
  },
  {
    id: "likes",
    method: "GET",
    path: "/v1/users/:username/likes",
    status: "unavailable",
    summary: "用户的点赞时间线",
    note: "访客身份调用 likesQuery 持续返回 404；可能需要登录会话，或该内部查询已变更。本项目不提供登录态绕过。",
  },
  {
    id: "followers",
    method: "GET",
    path: "/v1/users/:username/followers",
    status: "unavailable",
    summary: "粉丝列表",
    note: "访客身份调用 followersQuery 返回 404；资料中的粉丝总数仍可在 user_profile 中读取。",
  },
  {
    id: "following",
    method: "GET",
    path: "/v1/users/:username/following",
    status: "unavailable",
    summary: "关注列表",
    note: "访客身份调用 followingQuery 返回 404；资料中的关注总数仍可在 user_profile 中读取。",
  },
  {
    id: "replies_timeline",
    method: "GET",
    path: "/v1/users/:username/replies",
    status: "unavailable",
    summary: "用户的回复时间线",
    note: "访客调用 UserRepliesTimeline 返回 404。单条推文的可见回复请使用 GET /v1/tweets/:id/replies。",
  },
  {
    id: "search",
    method: "GET",
    path: "/v1/search/tweets",
    status: "unavailable",
    summary: "搜索近期推文",
    note: "访客调用 SearchByRawQuery 返回 404；可能需登录或该内部查询已变更。本项目不提供搜索绕过或登录身份。",
  },
];
