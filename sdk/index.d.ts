/**
 * Entry types for @rodit/rodit-auth-be.
 * Covers login, authorize, and webhook middleware surfaces used by integrators.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

export type ExpressRequest = IncomingMessage & {
  body?: unknown;
  headers: IncomingMessage["headers"] & Record<string, string | string[] | undefined>;
  method?: string;
  path?: string;
  url?: string;
  user?: unknown;
  jwt_token?: string;
  rateLimit?: unknown;
  requestId?: string;
  [key: string]: unknown;
};

export type ExpressResponse = ServerResponse & {
  status: (code: number) => ExpressResponse;
  json: (body: unknown) => ExpressResponse;
  [key: string]: unknown;
};

export type NextFunction = (err?: unknown) => void;
export type RequestHandler = (
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction
) => void | Promise<void>;

/**
 * Persists session JWTs outside process memory, keyed by API base URL
 * (no trailing slash). `set(baseUrl, null)` clears the entry.
 */
export interface RoditTokenStore {
  get(baseUrl: string): string | null | undefined | Promise<string | null | undefined>;
  set(baseUrl: string, token: string | null): void | Promise<void>;
}

export interface RoditClientOptions {
  credentialsFilePath?: string;
  testMode?: boolean;
  apiVersion?: string;
  tokenStore?: RoditTokenStore;
}

export interface RoditRequestOptions extends Record<string, unknown> {
  /** API base to call; defaults to the client's own subjectuniqueidentifier_url. */
  baseUrl?: string;
  /** On 401, reread tokenStore then refresh / re-login once against `baseUrl` and retry. Default true. */
  autoRefresh?: boolean;
  /** Resolve a RoditFullResponse for every HTTP status instead of throwing on non-2xx. */
  fullResponse?: boolean;
  headers?: Record<string, string>;
}

export interface RoditFullResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  /** Parsed JSON when the body is JSON, raw text otherwise, null when empty. */
  body: unknown;
}

export interface RoditRefreshOptions {
  refreshPath?: string;
  preferLogin?: boolean;
  baseUrl?: string;
}

export interface LoginTimestampChallenge {
  timestamp: number;
  timestamp_iso: string;
  /** Mandatory since 11.0.0 — the gate MUST issue it; login bodies omit it at their peril (400 LOGIN_NONCE_REQUIRED). */
  nonce: string;
  [key: string]: unknown;
}

export interface JwtValidationResult {
  valid: boolean;
  payload?: Record<string, unknown>;
  error?: string;
  [key: string]: unknown;
}

export declare class RoditClient {
  constructor(options?: RoditClientOptions);
  static create(role: "server" | "client" | "portal", options?: RoditClientOptions): Promise<RoditClient>;
  static createTestInstance(options?: RoditClientOptions): Promise<RoditClient>;

  readonly authenticate: RequestHandler;
  readonly authenticateForLogout: RequestHandler;
  readonly authenticateForRefresh: RequestHandler;
  readonly authorize: RequestHandler;

  init(options?: RoditClientOptions): Promise<void>;
  request(
    method: string,
    path: string,
    data: unknown,
    options: RoditRequestOptions & { fullResponse: true }
  ): Promise<RoditFullResponse>;
  request(method: string, path: string, data?: unknown, options?: RoditRequestOptions): Promise<unknown>;
  setTokenStore(store: RoditTokenStore | null): void;
  refreshToken(options?: RoditRefreshOptions): Promise<string | null | undefined>;
  isOperationPermitted(method: string, path: string): boolean;
  isTokenValid(): boolean;
  isAuthenticated(): Promise<boolean>;
  getSessionToken(): Promise<string | null | undefined>;
  setSessionToken(token: string): Promise<void>;
  validateToken(token: string, options?: Record<string, unknown>): Promise<JwtValidationResult>;
  generateToken(payload: Record<string, unknown>, options?: Record<string, unknown>): Promise<string>;
  login_client(req: ExpressRequest, res: ExpressResponse): Promise<unknown>;
  login_client_withnep413(
    req: ExpressRequest,
    res: ExpressResponse,
    configOwnRodit?: Record<string, unknown> | null
  ): Promise<unknown>;
  logout_client(req: ExpressRequest, res: ExpressResponse): Promise<unknown>;
  refresh_client(req: ExpressRequest, res: ExpressResponse): Promise<unknown>;
  login_server(options?: Record<string, unknown>): Promise<unknown>;
  login_portal(configOwnRodit: Record<string, unknown>, port: number, options?: Record<string, unknown>): Promise<unknown>;
  logout_server(options?: Record<string, unknown>): Promise<unknown>;
  getClaimRateLimitMiddleware(): RequestHandler;
  getRateLimitMiddleware(): RequestHandler;
  getLoggingMiddleware(): RequestHandler;
  getVersioningMiddleware(): RequestHandler;
  getConfig(): unknown;
  getConfigOwnRodit(): Promise<unknown>;
  getStateManager(): unknown;
  getRoditManager(): unknown;
  getSessionManager(): unknown;
  getLogger(): unknown;
  getBlockchainService(): unknown;
  getWebhookHandler(): unknown;
  getUtils(): unknown;
  sendWebhook(data: unknown, req?: unknown, options?: Record<string, unknown>): Promise<unknown>;
  send_webhook(data: unknown, req?: unknown, options?: Record<string, unknown>): Promise<unknown>;
  registerWebhook(eventType: string, callbackUrl?: string): Promise<unknown>;
  unregisterWebhook(eventType: string, callbackUrl?: string): Promise<unknown>;
  /**
   * True only when a real own RODiT token was found for the implicit account.
   * False when initialization fell back to the minimal/partial configuration.
   */
  hasOwnRodit(): Promise<boolean>;
}

export declare function createLoginTimestampChallenge(
  options?: Record<string, unknown>
): Promise<LoginTimestampChallenge> | LoginTimestampChallenge;

export declare function login_client(
  req: ExpressRequest,
  res: ExpressResponse
): Promise<unknown>;

export declare function login_server(
  configOwnRodit: Record<string, unknown>,
  options?: Record<string, unknown>
): Promise<unknown>;

export declare function login_portal(
  configOwnRodit: Record<string, unknown>,
  port: number,
  options?: Record<string, unknown>
): Promise<unknown>;

export declare function logout_client(
  req: ExpressRequest,
  res: ExpressResponse
): Promise<unknown>;

export declare function refresh_client(
  req: ExpressRequest,
  res: ExpressResponse
): Promise<unknown>;

export declare function logout_server(
  jwtToken: string,
  options?: Record<string, unknown>
): Promise<unknown>;

export declare function login_client_withnep413(
  req: ExpressRequest,
  res: ExpressResponse,
  configOwnRodit?: Record<string, unknown> | null
): Promise<unknown>;

export declare function validate_jwt_token_be(
  token: string,
  options?: Record<string, unknown>
): Promise<JwtValidationResult>;

export declare function generate_jwt_token(
  payload: Record<string, unknown>,
  options?: Record<string, unknown>
): Promise<string>;

export interface WebhookAuthenticationResult {
  isValid: boolean;
  duration?: number;
  message?: string;
  requestId?: string;
  error?: { message?: string; code?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export declare function authenticate_webhook(
  payload: string,
  signatureHexOfPayload: string,
  timestamp: number | string,
  serverPublicKeyBase64url: string
): Promise<WebhookAuthenticationResult>;

export declare function parseRoditJwtDurationSeconds(
  metadata: { jwt_duration?: string | number } | null | undefined
): number;

export declare function resolveSessionExpirationUnix(
  peer_rodit: unknown,
  own_rodit: unknown,
  nowUnixSeconds: number
): Promise<number>;

export declare function resolveCredentialExpirationUnix(
  nowUnixSeconds: number,
  sessionExpirationUnix: number,
  own_rodit: unknown
): number;

export declare const authenticate_apicall: RequestHandler;
export declare const authenticate_logout: RequestHandler;
export declare const validatepermissions: RequestHandler;
export declare const enforceRateLimitFromClaims: RequestHandler;

export interface WebhookHandlerModule {
  createRawBodyParser: (...args: unknown[]) => RequestHandler;
  createWebhookProcessingMiddleware: (...args: unknown[]) => RequestHandler;
  createPublicKeyMiddleware: (...args: unknown[]) => RequestHandler;
  createWebhookAuthenticationMiddleware: (...args: unknown[]) => RequestHandler;
  createWebhookHandler: (...args: unknown[]) => unknown;
  processWebhookEvent: (...args: unknown[]) => Promise<unknown>;
  send_webhook: (...args: unknown[]) => Promise<unknown>;
  extractWebhookSignerKey: (...args: unknown[]) => string | null | undefined;
  extractWebhookSessionId: (...args: unknown[]) => string | null | undefined;
  WebhookEventHandlerFactory: new (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

export declare const webhookHandler: WebhookHandlerModule;
export declare const extractWebhookSignerKey: WebhookHandlerModule["extractWebhookSignerKey"];
export declare const extractWebhookSessionId: WebhookHandlerModule["extractWebhookSessionId"];
export declare const createWebhookHandler: WebhookHandlerModule["createWebhookHandler"];
export declare const processWebhookEvent: WebhookHandlerModule["processWebhookEvent"];
export declare const WebhookEventHandlerFactory: WebhookHandlerModule["WebhookEventHandlerFactory"];

export declare const logger: unknown;
export declare const stateManager: unknown;
export declare const sessionManager: unknown;
export declare const config: unknown;
export declare const utils: unknown;
export declare const blockchainService: unknown;
export declare const versionManager: unknown;
export declare const VersionManager: unknown;
export declare const performanceService: unknown;
export declare const errorResponse: unknown;
export declare const loggingmw: unknown;
export declare const ratelimitmw: unknown;
export declare const versioningMiddleware: unknown;

export declare function sendError(...args: unknown[]): unknown;
export declare function buildErrorResponse(...args: unknown[]): unknown;
export declare function setExpressSessionStore(...args: unknown[]): unknown;
export declare function configureStorageFromConfig(...args: unknown[]): unknown;
export declare function validateConfig(...args: unknown[]): unknown;
export declare function healthCheckRPC(...args: unknown[]): Promise<unknown>;
export declare function resolveHealthyNearRpcUrl(...args: unknown[]): Promise<string>;
export declare function fetchWithRetry(...args: unknown[]): Promise<unknown>;
export declare function nearorg_rpc_timestamp(...args: unknown[]): Promise<unknown>;
export declare function api_fetchpublickeybytes(options: {
  token_id: string;
  block_id?: string | number;
}): Promise<{
  token_id: string;
  publicKey: string | null;
  owner_id: string | null;
  source: string | null;
  txHash: string | null;
  blockHeight: number | string | null;
  cacheMiss: unknown;
  publicKeyBytes: Uint8Array | null;
  raw: Record<string, unknown>;
}>;
export declare const NearRpcError: unknown;

export declare const services: {
  logger: unknown;
  sendError: typeof sendError;
  buildErrorResponse: typeof buildErrorResponse;
  errorResponse: unknown;
  utils: unknown;
  config: unknown;
  performanceService: unknown;
};
