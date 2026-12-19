/**
 * Optional Worker bindings. The proxy acquires its own X guest session, so
 * neither binding is required for local development or a basic deployment.
 */
export interface Env {
  /** If set, callers must present this key as `Authorization: Bearer <API_KEY>`. */
  API_KEY?: string;
  /** Optional override for the public web bearer embedded in X's frontend. */
  X_WEB_BEARER?: string;
}
