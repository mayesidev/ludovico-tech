export interface AppEnv {
  Bindings: {
    DB: D1Database;
    CF_VERSION_METADATA?: { id: string };
    ASSETS?: Fetcher;
    TMDB_READ_ACCESS_TOKEN?: string;
    APP_ENV?: string;
    AUTH_MODE?: string;
    APP_VERSION?: string;
    CREDITS_DESCRIPTION?: string[];
    GIT_SHA?: string;
    MAINTENANCE_MODE?: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    GOOGLE_REDIRECT_URI?: string;
    ALLOWED_EMAILS?: string;
  };
}

export type AppEnvironment = "development" | "production" | "staging" | "test";
export type AuthMode = "development" | "google";

export interface RuntimeConfig {
  authMode: AuthMode;
  environment: AppEnvironment;
}

export class RuntimeConfigurationError extends Error {
  constructor() {
    super("Application runtime configuration is invalid");
    this.name = "RuntimeConfigurationError";
  }
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
}

export const SESSION_COOKIE_NAME = "ludovico_tech_session";
export const SESSION_ABSOLUTE_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_IDLE_LIFETIME_SECONDS = 24 * 60 * 60;
const SESSION_ACTIVITY_TOUCH_INTERVAL_SECONDS = 60 * 60;

export const getRuntimeConfig = (env: AppEnv["Bindings"]): RuntimeConfig => {
  const environment = env.APP_ENV;
  const authMode = env.AUTH_MODE;
  const deployed = environment === "staging" || environment === "production";
  if (
    (environment !== "development" &&
      environment !== "test" &&
      environment !== "staging" &&
      environment !== "production") ||
    (authMode !== "development" && authMode !== "google") ||
    (deployed ? authMode !== "google" : authMode !== "development")
  ) {
    throw new RuntimeConfigurationError();
  }
  return { authMode, environment };
};

export const isDevelopmentAuth = (env: AppEnv["Bindings"]) => {
  const config = getRuntimeConfig(env);
  return config.authMode === "development";
};

export const isMaintenanceMode = (env: AppEnv["Bindings"]) => {
  if (
    env.MAINTENANCE_MODE !== undefined &&
    env.MAINTENANCE_MODE !== "false" &&
    env.MAINTENANCE_MODE !== "true"
  ) {
    throw new RuntimeConfigurationError();
  }
  return env.MAINTENANCE_MODE === "true";
};

export const isSecureEnvironment = (environment: AppEnvironment) =>
  environment === "staging" || environment === "production";

export const getAllowedEmails = (env: AppEnv["Bindings"]) =>
  new Set(
    (env.ALLOWED_EMAILS ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );

export const isDeploymentReady = (env: AppEnv["Bindings"]) => {
  const config = getRuntimeConfig(env);
  if (!isSecureEnvironment(config.environment)) {
    return true;
  }
  return Boolean(
    env.TMDB_READ_ACCESS_TOKEN &&
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    env.GOOGLE_REDIRECT_URI &&
    getAllowedEmails(env).size,
  );
};

export const now = () => new Date().toISOString();

export const newId = () => crypto.randomUUID();

export { normalizeTitle } from "../shared/normalize-title";

const base64Url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

export const createCodeVerifier = () =>
  base64Url(crypto.getRandomValues(new Uint8Array(32)));

export const createState = () =>
  base64Url(crypto.getRandomValues(new Uint8Array(24)));

export const createSessionId = () =>
  base64Url(crypto.getRandomValues(new Uint8Array(32)));

export const sha256Base64Url = async (value: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return base64Url(new Uint8Array(digest));
};

const getCookie = (request: Request, name: string) => {
  const cookies = request.headers.get("Cookie")?.split(";") ?? [];
  const match = cookies
    .map((cookie) => cookie.trim().split("="))
    .find(([key]) => key === name);
  return match?.[1] ?? null;
};

const isTrustedDevelopmentRequest = (request: Request) => {
  const origin = request.headers.get("Origin");
  if (origin !== null) {
    return origin === new URL(request.url).origin;
  }

  const fetchSite = request.headers.get("Sec-Fetch-Site");
  return (
    fetchSite === null || fetchSite === "none" || fetchSite === "same-origin"
  );
};

export const getAuthenticatedUser = async (
  env: AppEnv["Bindings"],
  request: Request,
): Promise<AuthenticatedUser | null> => {
  const config = getRuntimeConfig(env);
  if (config.authMode === "development") {
    if (!isTrustedDevelopmentRequest(request)) {
      return null;
    }
    return {
      id: "local-developer",
      email: "local@example.test",
      displayName: "Local developer",
    };
  }

  const sessionId = getCookie(request, SESSION_COOKIE_NAME);
  if (!sessionId) {
    return null;
  }
  const session = await env.DB.prepare(
    `SELECT users.id, users.email, users.display_name,
            auth_sessions.expires_at, auth_sessions.last_active_at
     FROM auth_sessions JOIN users ON users.id = auth_sessions.user_id
     WHERE auth_sessions.id = ?`,
  )
    .bind(sessionId)
    .first<{
      id: string;
      email: string;
      display_name: string | null;
      expires_at: string;
      last_active_at: string;
    }>();
  if (!session) {
    return null;
  }
  const timestamp = now();
  const timestampMs = Date.parse(timestamp);
  const expiresAtMs = Date.parse(session.expires_at);
  const lastActiveAtMs = Date.parse(session.last_active_at);
  if (
    !Number.isFinite(expiresAtMs) ||
    !Number.isFinite(lastActiveAtMs) ||
    expiresAtMs <= timestampMs ||
    lastActiveAtMs > timestampMs ||
    lastActiveAtMs <= timestampMs - SESSION_IDLE_LIFETIME_SECONDS * 1000
  ) {
    await env.DB.prepare("DELETE FROM auth_sessions WHERE id = ?")
      .bind(sessionId)
      .run();
    return null;
  }
  if (!getAllowedEmails(env).has(session.email.toLowerCase())) {
    return null;
  }
  if (
    lastActiveAtMs <=
    timestampMs - SESSION_ACTIVITY_TOUCH_INTERVAL_SECONDS * 1000
  ) {
    await env.DB.prepare(
      `UPDATE auth_sessions SET last_active_at = ?
       WHERE id = ? AND last_active_at = ?`,
    )
      .bind(timestamp, sessionId, session.last_active_at)
      .run();
  }
  return {
    id: session.id,
    email: session.email,
    displayName: session.display_name ?? session.email,
  };
};

export const sessionCookie = (
  value: string,
  production: boolean,
  maxAge = SESSION_ABSOLUTE_LIFETIME_SECONDS,
) =>
  `${SESSION_COOKIE_NAME}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${production ? "; Secure" : ""}`;

export const sessionIdFromRequest = (request: Request) =>
  getCookie(request, SESSION_COOKIE_NAME);
