import { env } from "cloudflare:workers";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { getTmdbMetadataContractId } from "../shared/tmdb-metadata-contract";
import type { AppEnv } from "./env";
import { sha256Base64Url } from "./env";
import { createApp } from "./index";

const app = createApp();
const future = "2099-08-04T00:00:00.000Z";
const past = "2000-08-04T00:00:00.000Z";
const invitedEmail = "invited@example.test";

const requestUrl = (input: Parameters<typeof fetch>[0]) =>
  new URL(input instanceof Request ? input.url : input);

const googleConfiguration = {
  ALLOWED_EMAILS: invitedEmail,
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_REDIRECT_URI: "https://ludovico-tech.test/api/auth/google/callback",
};

const productionEnv = (overrides: Partial<AppEnv["Bindings"]> = {}) =>
  ({
    ...env,
    APP_ENV: "production",
    AUTH_MODE: "google",
    TMDB_READ_ACCESS_TOKEN: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    GOOGLE_REDIRECT_URI: undefined,
    ALLOWED_EMAILS: undefined,
    ...overrides,
  }) as AppEnv["Bindings"];

const request = async (
  path: string,
  bindings: AppEnv["Bindings"],
  init?: RequestInit,
) => {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return app.fetch(
    new Request(`https://ludovico-tech.test${path}`, { ...init, headers }),
    bindings,
  );
};

const testCodeVerifier = "v".repeat(43);
const oauthCookie = (state: string) =>
  `__Host-ludovico_tech_oauth_${state}=${testCodeVerifier}`;

const insertOauthState = async (
  state = "test-oauth-state",
  expiresAt = future,
  returnTo = "/",
) => {
  await env.DB.prepare(
    "INSERT INTO oauth_states (state, code_verifier, created_at, expires_at, return_to) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(state, testCodeVerifier, past, expiresAt, returnTo)
    .run();
  return state;
};

const authenticated = async (
  overrides: Partial<AppEnv["Bindings"]> = {},
  expiresAt = future,
  lastActiveAt = new Date().toISOString(),
  email = invitedEmail,
) => {
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string }>();
  const userId = existing?.id ?? crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  if (!existing) {
    await env.DB.prepare(
      "INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(userId, email, "Invited User", past)
      .run();
  }
  await env.DB.prepare(
    `INSERT INTO auth_sessions
       (id, user_id, created_at, expires_at, last_active_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(sessionId, userId, past, expiresAt, lastActiveAt)
    .run();
  return {
    bindings: productionEnv({
      ALLOWED_EMAILS: email,
      ...overrides,
    }),
    cookie: `ludovico_tech_session=${sessionId}`,
    sessionId,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("production runtime configuration", () => {
  it.each(["false", "true"])(
    "reports the serving version on API probes with maintenance=%s",
    async (maintenance) => {
      const versionId = "11111111-2222-4333-8444-555555555555";
      const bindings = productionEnv({
        ...googleConfiguration,
        TMDB_READ_ACCESS_TOKEN: "test-token",
        MAINTENANCE_MODE: maintenance,
        CF_VERSION_METADATA: { id: versionId },
      });
      for (const path of ["/api/health", "/api/library?page=1&pageSize=25"]) {
        const response = await request(path, bindings, {
          headers: { "X-Ludovico-Worker-Version": "client-supplied-version" },
        });
        expect(response.headers.get("X-Ludovico-Worker-Version")).toBe(
          versionId,
        );
        expect(response.status).toBe(maintenance === "true" ? 503 : 200);
      }
    },
  );

  it("serves no application routes while a release is in maintenance", async () => {
    const bindings = productionEnv({
      ...googleConfiguration,
      APP_VERSION: "v5.0.3",
      GIT_SHA: "a".repeat(40),
      MAINTENANCE_MODE: "true",
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });
    const health = await request("/api/health", bindings);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({
      environment: "production",
      maintenance: true,
      ok: false,
      version: "v5.0.3",
    });

    const catalog = await request("/api/library", bindings);
    expect(catalog.status).toBe(503);
    expect(await catalog.json()).toMatchObject({ maintenance: true });
  });

  it("returns API 404s before the deployed asset fallback", async () => {
    const assetFetch = vi
      .fn()
      .mockResolvedValue(
        new Response("deployed application shell", { status: 200 }),
      );
    const bindings = productionEnv({
      ...googleConfiguration,
      ASSETS: { fetch: assetFetch } as unknown as Fetcher,
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });

    for (const path of [
      "/api/movies",
      "/api/collections",
      "/api/now-showing",
      "/api/tmdb-refresh/summary",
    ]) {
      const response = await request(path, bindings);
      expect(response.status).toBe(404);
      expect(response.headers.get("Content-Type")).toContain(
        "application/json",
      );
      expect(await response.json()).toEqual({ error: "Not found" });
    }
    expect(assetFetch).not.toHaveBeenCalled();

    const browserRoute = await request("/manager-office", bindings);
    expect(browserRoute.status).toBe(200);
    expect(await browserRoute.text()).toBe("deployed application shell");
    expect(assetFetch).toHaveBeenCalledOnce();
  });

  it("serves only the current deployment's credits and version", async () => {
    const description = ["Our family watchlist", "Pick a movie for Friday."];
    const family = await request(
      "/api/credits",
      productionEnv({
        ...googleConfiguration,
        APP_VERSION: "v1.2.3",
        CREDITS_DESCRIPTION: description,
      }),
    );
    expect(await family.json()).toEqual({ description, version: "v1.2.3" });

    const original = await request("/api/credits", productionEnv());
    expect(await original.json()).toEqual({ version: "unversioned" });
  });

  it("fails health closed for invalid or incomplete production bindings", async () => {
    const invalid = await request(
      "/api/health",
      productionEnv({ AUTH_MODE: "development" }),
    );
    expect(invalid.status).toBe(503);
    expect(await invalid.json()).toEqual({
      error: "Application is not configured",
    });

    const incomplete = await request("/api/health", productionEnv());
    expect(incomplete.status).toBe(503);
    expect(await incomplete.json()).toMatchObject({
      environment: "production",
      ok: false,
    });

    const ready = await request(
      "/api/health",
      productionEnv({
        ...googleConfiguration,
        APP_VERSION: "v5.0.3",
        GIT_SHA: "a".repeat(40),
        TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
      }),
    );
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      environment: "production",
      ok: true,
      version: "v5.0.3",
    });
  });
});

describe("Google authentication", () => {
  it("creates a short-lived state with an S256 PKCE challenge", async () => {
    const response = await request(
      "/api/auth/google?returnTo=%2Fmovies%2Fmovie-1%3Ffrom%3Dnow-showing",
      productionEnv(googleConfiguration),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const transactionCookie = response.headers.getSetCookie()[0];
    expect(transactionCookie).toContain("__Host-ludovico_tech_oauth_");
    expect(transactionCookie).toContain("Max-Age=600");
    expect(transactionCookie).toContain("HttpOnly");
    expect(transactionCookie).toContain("Secure");
    expect(transactionCookie).toContain("Path=/");
    expect(transactionCookie).toContain("SameSite=Lax");
    expect(transactionCookie).not.toContain("Domain=");
    const location = new URL(response.headers.get("Location") ?? "");
    const state = location.searchParams.get("state");
    expect(location.origin).toBe("https://accounts.google.com");
    expect(location.searchParams.get("scope")).toBe("openid email profile");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(state).toBeTruthy();

    const stored = await env.DB.prepare(
      "SELECT code_verifier, expires_at, return_to FROM oauth_states WHERE state = ?",
    )
      .bind(state)
      .first<{
        code_verifier: string;
        expires_at: string;
        return_to: string;
      }>();
    assert.exists(stored);
    expect(await sha256Base64Url(stored.code_verifier)).toBe(
      location.searchParams.get("code_challenge"),
    );
    expect(stored.expires_at > new Date().toISOString()).toBe(true);
    expect(stored.return_to).toBe("/movies/movie-1?from=now-showing");
  });

  it.each([
    "https://example.test/movies/movie-1",
    "//example.test/movies/movie-1",
    "/\\\\example.test/movies/movie-1",
  ])(
    "falls back to Now Showing for an unsafe return path: %s",
    async (returnTo) => {
      const response = await request(
        `/api/auth/google?returnTo=${encodeURIComponent(returnTo)}`,
        productionEnv(googleConfiguration),
      );
      const state = new URL(
        response.headers.get("Location") ?? "",
      ).searchParams.get("state");
      const stored = await env.DB.prepare(
        "SELECT return_to FROM oauth_states WHERE state = ?",
      )
        .bind(state)
        .first<{ return_to: string }>();

      expect(stored?.return_to).toBe("/");
    },
  );

  const beginSignIn = async (returnTo = "/") => {
    const response = await request(
      `/api/auth/google?returnTo=${encodeURIComponent(returnTo)}`,
      productionEnv(googleConfiguration),
    );
    const location = response.headers.get("Location");
    assert.exists(location);
    const state = new URL(location).searchParams.get("state");
    assert.exists(state);
    const cookie = response.headers.getSetCookie()[0].split(";")[0];
    return { state, cookie };
  };

  const mockGoogleSignIn = () =>
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = requestUrl(input).href;
      if (url === "https://oauth2.googleapis.com/token") {
        return Promise.resolve(
          Response.json({ access_token: "test-access-token" }),
        );
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Promise.resolve(
          Response.json({
            email: invitedEmail,
            email_verified: true,
            sub: "google-subject",
            name: "Invited User",
          }),
        );
      }
      return Promise.reject(new Error("Unexpected provider endpoint"));
    });

  it("rejects a callback from another browser without consuming its valid sign-in", async () => {
    const intended = await beginSignIn("/movies/movie-1");
    const other = await beginSignIn();
    const name = intended.cookie.split("=")[0];
    const fetchMock = vi.spyOn(globalThis, "fetch");
    for (const cookie of [
      undefined,
      other.cookie,
      `${name}=${"w".repeat(43)}`,
      `${name}=malformed`,
      intended.cookie.replace("__Host-", ""),
    ]) {
      const response = await request(
        `/api/auth/google/callback?code=test-code&state=${intended.state}`,
        productionEnv(googleConfiguration),
        cookie ? { headers: { Cookie: cookie } } : undefined,
      );
      expect(response.status).toBe(400);
      expect(
        response.headers
          .getSetCookie()
          .some((value) => value.startsWith("ludovico_tech_session=")),
      ).toBe(false);
      expect(
        await env.DB.prepare("SELECT state FROM oauth_states WHERE state = ?")
          .bind(intended.state)
          .first(),
      ).not.toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    const provider = mockGoogleSignIn();
    const response = await request(
      `/api/auth/google/callback?code=test-code&state=${intended.state}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: intended.cookie } },
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/movies/movie-1");
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("allows independent sign-ins in two tabs and clears only the completed transaction cookie", async () => {
    const first = await beginSignIn("/movies/movie-1");
    const second = await beginSignIn("/library");
    const provider = mockGoogleSignIn();
    const cookies = `${first.cookie}; ${second.cookie}`;
    for (const [transaction, returnTo] of [
      [first, "/movies/movie-1"],
      [second, "/library"],
    ] as const) {
      const response = await request(
        `/api/auth/google/callback?code=test-code&state=${transaction.state}`,
        productionEnv(googleConfiguration),
        { headers: { Cookie: cookies } },
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(returnTo);
      const cleared = response.headers
        .getSetCookie()
        .filter((value) => value.includes("Max-Age=0"));
      expect(cleared).toHaveLength(1);
      expect(cleared[0]).toContain(`${transaction.cookie.split("=")[0]}=;`);
      expect(
        response.headers
          .getSetCookie()
          .some((value) => value.startsWith("ludovico_tech_session=")),
      ).toBe(true);
    }
    expect(provider).toHaveBeenCalledTimes(4);
  });

  it("completes a bound sign-in only once under concurrent callbacks", async () => {
    const transaction = await beginSignIn();
    const provider = mockGoogleSignIn();
    const responses = await Promise.all(
      [1, 2].map(() =>
        request(
          `/api/auth/google/callback?code=test-code&state=${transaction.state}`,
          productionEnv(googleConfiguration),
          { headers: { Cookie: transaction.cookie } },
        ),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      302, 400,
    ]);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("clears a cancelled transaction while preserving an existing session", async () => {
    const transaction = await beginSignIn();
    const session = await authenticated(googleConfiguration);
    const provider = vi.spyOn(globalThis, "fetch");
    const response = await request(
      `/api/auth/google/callback?error=access_denied&state=${transaction.state}`,
      session.bindings,
      { headers: { Cookie: `${transaction.cookie}; ${session.cookie}` } },
    );
    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    expect(response.headers.getSetCookie()[0]).toContain("Max-Age=0");
    expect(
      await env.DB.prepare("SELECT state FROM oauth_states WHERE state = ?")
        .bind(transaction.state)
        .first(),
    ).toBeNull();
    expect(provider).not.toHaveBeenCalled();
    const me = await request("/api/auth/me", session.bindings, {
      headers: { Cookie: session.cookie },
    });
    expect(await me.json()).toMatchObject({ authenticated: true });
  });

  it.each(["bad;state", "x".repeat(129)])(
    "rejects malformed callback state without a server error",
    async (state) => {
      const provider = vi.spyOn(globalThis, "fetch");
      const response = await request(
        `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
        productionEnv(googleConfiguration),
      );
      expect(response.status).toBe(400);
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("rejects callbacks without a valid unexpired state", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const missing = await request(
      "/api/auth/google/callback?code=test-code",
      productionEnv(googleConfiguration),
    );
    const expiredState = await insertOauthState("expired-state", past);
    const expired = await request(
      `/api/auth/google/callback?code=test-code&state=${expiredState}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(expiredState) } },
    );

    expect(missing.status).toBe(400);
    expect(expired.status).toBe(400);
    expect(await expired.text()).toBe("OAuth state expired");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("consumes OAuth state once even when token exchange fails", async () => {
    const state = await insertOauthState();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("private upstream body", { status: 500 }),
      );

    const first = await request(
      `/api/auth/google/callback?code=test-code&state=${state}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(state) } },
    );
    const replay = await request(
      `/api/auth/google/callback?code=test-code&state=${state}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(state) } },
    );

    expect(first.status).toBe(502);
    expect(await first.text()).toBe("Authentication provider unavailable");
    expect(replay.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps malformed token and profile responses to a generic failure", async () => {
    const tokenState = await insertOauthState("token-state");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: "private" }), { status: 200 }),
    );
    const tokenFailure = await request(
      `/api/auth/google/callback?code=test-code&state=${tokenState}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(tokenState) } },
    );

    const profileState = await insertOauthState("profile-state");
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "test-access-token" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response("private profile body", { status: 503 }),
      );
    const profileFailure = await request(
      `/api/auth/google/callback?code=test-code&state=${profileState}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(profileState) } },
    );

    expect(tokenFailure.status).toBe(502);
    expect(profileFailure.status).toBe(502);
    expect(await profileFailure.text()).toBe(
      "Authentication provider unavailable",
    );
  });

  it("rejects unverified, unidentified, and uninvited profiles", async () => {
    const profiles = [
      { email: invitedEmail, email_verified: false, sub: "google-subject" },
      { email: invitedEmail, email_verified: true },
      {
        email: "not-invited@example.test",
        email_verified: true,
        sub: "google-subject",
      },
    ];

    for (const [index, profile] of profiles.entries()) {
      const state = await insertOauthState(`rejected-state-${index}`);
      const fetchMock = vi.spyOn(globalThis, "fetch");
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: "test-access-token" }), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(profile), { status: 200 }),
        );
      const response = await request(
        `/api/auth/google/callback?code=test-code&state=${state}`,
        productionEnv(googleConfiguration),
        { headers: { Cookie: oauthCookie(state) } },
      );
      expect(response.status).toBe(403);
      vi.restoreAllMocks();
    }
  });

  it("creates an allowlisted session and returns only the public user", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-09-14T12:00:00.000Z");
    const state = await insertOauthState(
      "successful-state",
      future,
      "/movies/movie-1?from=now-showing",
    );
    const fetchMock = vi.spyOn(globalThis, "fetch");
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "test-access-token" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: invitedEmail,
            email_verified: true,
            name: "Invited User",
            sub: "google-subject",
          }),
          { status: 200 },
        ),
      );

    const callback = await request(
      `/api/auth/google/callback?code=test-code&state=${state}`,
      productionEnv(googleConfiguration),
      { headers: { Cookie: oauthCookie(state) } },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("Location")).toBe(
      "/movies/movie-1?from=now-showing",
    );
    const cookie =
      callback.headers
        .getSetCookie()
        .find((value) => value.startsWith("ludovico_tech_session=")) ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=604800");
    expect(cookie).toContain("Secure");
    const sessionId = /^ludovico_tech_session=([^;]+)/.exec(cookie)?.[1];
    expect(sessionId).toBeTruthy();
    expect(
      await env.DB.prepare(
        `SELECT created_at, expires_at, last_active_at
         FROM auth_sessions WHERE id = ?`,
      )
        .bind(sessionId)
        .first(),
    ).toEqual({
      created_at: "2026-09-14T12:00:00.000Z",
      expires_at: "2026-09-21T12:00:00.000Z",
      last_active_at: "2026-09-14T12:00:00.000Z",
    });

    const me = await request(
      "/api/auth/me",
      productionEnv(googleConfiguration),
      { headers: { Cookie: cookie.split(";")[0] } },
    );
    expect(me.headers.get("Cache-Control")).toBe("no-store");
    expect(await me.json()).toEqual({
      user: { displayName: "Invited User", email: invitedEmail },
      authenticated: true,
      local: false,
    });
  });

  it("rejects and removes expired sessions", async () => {
    const session = await authenticated({}, past);
    const response = await request("/api/auth/me", session.bindings, {
      headers: { Cookie: session.cookie },
    });

    expect(
      (await response.json<{ authenticated: boolean }>()).authenticated,
    ).toBe(false);
    expect(
      await env.DB.prepare("SELECT id FROM auth_sessions WHERE id = ?")
        .bind(session.sessionId)
        .first(),
    ).toBeNull();
  });

  it.each([
    [
      "absolute lifetime",
      "2026-09-14T12:00:00.000Z",
      "2026-09-14T11:59:59.999Z",
    ],
    ["idle lifetime", "2099-08-04T00:00:00.000Z", "2026-09-13T12:00:00.000Z"],
  ])(
    "rejects a session exactly at its %s boundary",
    async (_, expiry, active) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime("2026-09-14T12:00:00.000Z");
      const session = await authenticated({}, expiry, active);

      const response = await request("/api/auth/me", session.bindings, {
        headers: { Cookie: session.cookie },
      });

      expect(await response.json()).toMatchObject({ authenticated: false });
      expect(
        await env.DB.prepare("SELECT id FROM auth_sessions WHERE id = ?")
          .bind(session.sessionId)
          .first(),
      ).toBeNull();
    },
  );

  it("touches hourly activity without extending absolute expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-09-14T12:00:00.000Z");
    const expiry = "2026-09-20T12:00:00.000Z";
    const session = await authenticated({}, expiry, "2026-09-14T11:00:00.000Z");

    const response = await request("/api/auth/me", session.bindings, {
      headers: { Cookie: session.cookie },
    });

    expect(await response.json()).toMatchObject({ authenticated: true });
    expect(
      await env.DB.prepare(
        `SELECT expires_at, last_active_at FROM auth_sessions WHERE id = ?`,
      )
        .bind(session.sessionId)
        .first(),
    ).toEqual({
      expires_at: expiry,
      last_active_at: "2026-09-14T12:00:00.000Z",
    });
  });

  it("does not rewrite recent session activity", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-09-14T12:00:00.000Z");
    const lastActiveAt = "2026-09-14T11:00:00.001Z";
    const session = await authenticated({}, future, lastActiveAt);

    const response = await request("/api/auth/me", session.bindings, {
      headers: { Cookie: session.cookie },
    });

    expect(await response.json()).toMatchObject({ authenticated: true });
    expect(
      await env.DB.prepare(
        "SELECT last_active_at FROM auth_sessions WHERE id = ?",
      )
        .bind(session.sessionId)
        .first(),
    ).toEqual({ last_active_at: lastActiveAt });
  });

  it("stops authorizing a session after its email leaves the allowlist", async () => {
    const session = await authenticated({
      ALLOWED_EMAILS: "another@example.test",
    });
    const response = await request("/api/auth/me", session.bindings, {
      headers: { Cookie: session.cookie },
    });

    expect(await response.json()).toMatchObject({ authenticated: false });
  });

  it("deletes the current session on logout and clears its cookie", async () => {
    const session = await authenticated();
    const response = await request("/api/auth/logout", session.bindings, {
      method: "POST",
      headers: { Cookie: session.cookie },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(
      await env.DB.prepare("SELECT id FROM auth_sessions WHERE id = ?")
        .bind(session.sessionId)
        .first(),
    ).toBeNull();
  });
});

describe("authenticated attribution", () => {
  it("matches personal scores and phrases only in their owner's Library search", async () => {
    const author = await authenticated();
    const other = await authenticated(
      {},
      future,
      new Date().toISOString(),
      "other@example.test",
    );
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO movies (id, title, added_at) VALUES ('film', 'Screening', '2026-01-01')",
      ),
      env.DB.prepare(
        "INSERT INTO ratings (movie_id, score, phrase) VALUES ('film', 4, 'Shared')",
      ),
      env.DB.prepare(
        `INSERT INTO personal_ratings (movie_id, user_id, score, phrase)
         SELECT 'film', id, 3.5, 'Popcorn' FROM users WHERE email = ?`,
      ).bind(invitedEmail),
    ]);

    for (const search of ["3.5", "popcorn"]) {
      const path = `/api/library?search=${search}&status=watched&sort=rating`;
      for (const viewer of [author, other, null]) {
        const response = await request(
          path,
          viewer?.bindings ?? author.bindings,
          {
            headers: viewer ? { Cookie: viewer.cookie } : {},
          },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          counts: { total: 1, unwatched: 0 },
          movies:
            viewer === author
              ? [
                  {
                    id: "film",
                    my_rating_score: 3.5,
                    my_rating_phrase: "Popcorn",
                  },
                ]
              : [],
          pagination: { total: viewer === author ? 1 : 0 },
        });
      }
    }
  });

  it("limits attributed ratings to members and Library scores to their owner", async () => {
    const secondEmail = "another@example.test";
    const first = await authenticated({
      ALLOWED_EMAILS: [invitedEmail, secondEmail].join(","),
    });
    const second = await authenticated(
      {},
      future,
      new Date().toISOString(),
      secondEmail,
    );
    await env.DB.prepare(
      "UPDATE users SET display_name = email WHERE email = ?",
    )
      .bind(secondEmail)
      .run();
    const fetchAs = async (cookie: string, path: string, body?: object) =>
      request(path, first.bindings, {
        headers: { Cookie: cookie },
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
      });
    const created = await fetchAs(first.cookie, "/api/movies", {
      title: "Screening",
    });
    const { movie } = await created.json<{ movie: { id: string } }>();
    const detail = `/api/movies/${movie.id}`;
    const personal = `${detail}/personal-rating`;
    await fetchAs(first.cookie, `${detail}/rate`, {
      score: 4,
      phrase: "Shared",
    });
    expect(await (await fetchAs(first.cookie, detail)).json()).toMatchObject({
      movie: { personalRatings: [] },
    });
    expect((await fetchAs("", personal, { score: 1 })).status).toBe(401);
    expect(
      (
        await fetchAs(first.cookie, personal, {
          score: 0,
          userId: "someone-else",
        })
      ).status,
    ).toBe(200);
    const retry = await fetchAs(first.cookie, personal, {
      score: 0,
      phrase: "   ",
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ score: 0, phrase: null });
    const library = "/api/library";
    expect(await (await fetchAs(second.cookie, library)).json()).toMatchObject({
      movies: [{ my_rating_score: null, my_rating_phrase: null }],
    });
    expect(
      (
        await fetchAs(second.cookie, personal, {
          score: 3.5,
          phrase: "Private",
        })
      ).status,
    ).toBe(200);

    const memberDetail = await fetchAs(first.cookie, detail);
    expect(memberDetail.headers.get("Cache-Control")).toContain("no-store");
    const body = await memberDetail.json<{
      movie: { personalRatings: object[] };
    }>();
    expect(body.movie.personalRatings).toEqual([
      {
        id: expect.any(Number) as unknown,
        by: "Invited User",
        mine: true,
        score: 0,
        phrase: null,
      },
      {
        id: expect.any(Number) as unknown,
        by: "Unknown user",
        mine: false,
        score: 3.5,
        phrase: "Private",
      },
    ]);
    expect(await (await fetchAs(first.cookie, library)).json()).toMatchObject({
      movies: [{ rating_score: 4, my_rating_score: 0, my_rating_phrase: null }],
    });
    const memberLibrary = await fetchAs(
      second.cookie,
      library + "?search=Screening&sort=rating",
    );
    expect(memberLibrary.headers.get("Cache-Control")).toContain("no-store");
    expect(await memberLibrary.json()).toMatchObject({
      movies: [
        { rating_score: 4, my_rating_score: 3.5, my_rating_phrase: "Private" },
      ],
    });
    const guest = await (await fetchAs("", detail)).json<{ movie: object }>();
    expect(guest.movie).not.toHaveProperty("personalRatings");
    expect(guest.movie).toMatchObject({
      rating_score: 4,
      rating_phrase: "Shared",
    });
    const publicPage = await (
      await fetchAs("", library)
    ).json<{ movies: object[] }>();
    expect(publicPage.movies[0]).not.toHaveProperty("my_rating_score");
    expect(publicPage.movies[0]).not.toHaveProperty("my_rating_phrase");
  });

  it("resolves localized attribution without exposing it publicly", async () => {
    const session = await authenticated();
    const created = await request("/api/movies", session.bindings, {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: JSON.stringify({
        collectionName: "Attribution Collection",
        title: "Attributed Movie",
      }),
    });
    const createdMovie = (
      await created.json<{
        movie: { collection_id: string; id: string };
      }>()
    ).movie;
    await request(`/api/movies/${createdMovie.id}/rate`, session.bindings, {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: JSON.stringify({ phrase: "Attributable", score: 4 }),
    });
    const stored = await env.DB.prepare(
      "SELECT added_by FROM movies WHERE id = ?",
    )
      .bind(createdMovie.id)
      .first<{ added_by: string }>();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, refresh_after, updated_at, updated_by)
         VALUES (?, 42, ?, ?, ?)`,
      ).bind(createdMovie.id, future, past, stored?.added_by ?? null),
      env.DB.prepare(
        `UPDATE now_showing
         SET movie_id = ?, rolled_at = ?, rolled_by = ?
         WHERE id = 1`,
      ).bind(createdMovie.id, past, stored?.added_by ?? null),
    ]);

    const publicDetail = await request(
      `/api/movies/${createdMovie.id}`,
      session.bindings,
    );
    const publicMovie = (await publicDetail.json<{ movie: object }>()).movie;
    expect(publicMovie).not.toHaveProperty("audit");
    expect(publicMovie).not.toHaveProperty("added_by");
    expect(publicMovie).not.toHaveProperty("updated_by");

    const privateDetail = await request(
      `/api/movies/${createdMovie.id}`,
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(await privateDetail.json()).toMatchObject({
      movie: {
        audit: {
          added: { at: expect.any(String) as unknown, by: "Invited User" },
          metadata: { at: past, by: "Invited User" },
          rating: { at: expect.any(String) as unknown, by: "Invited User" },
          updated: { at: expect.any(String) as unknown, by: "Invited User" },
        },
      },
    });

    const publicCollection = await request(
      `/api/collections/${createdMovie.collection_id}`,
      session.bindings,
    );
    expect(
      (await publicCollection.json<{ collection: object }>()).collection,
    ).not.toHaveProperty("audit");
    const privateCollection = await request(
      `/api/collections/${createdMovie.collection_id}`,
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(await privateCollection.json()).toMatchObject({
      collection: {
        audit: {
          created: { at: expect.any(String) as unknown, by: "Invited User" },
          updated: { at: expect.any(String) as unknown, by: "Invited User" },
        },
      },
    });

    const publicHome = await request("/api/home", session.bindings);
    const publicNowShowing = (await publicHome.json<{ nowShowing: object }>())
      .nowShowing;
    expect(publicNowShowing).not.toHaveProperty("audit");
    expect(publicNowShowing).not.toHaveProperty("rolled_at");
    expect(publicNowShowing).not.toHaveProperty("rolled_by");
    const privateHome = await request("/api/home", session.bindings, {
      headers: { Cookie: session.cookie },
    });
    expect(await privateHome.json()).toMatchObject({
      nowShowing: {
        audit: {
          movie: {
            added: { at: expect.any(String) as unknown, by: "Invited User" },
            metadata: { at: past, by: "Invited User" },
            rating: { at: expect.any(String) as unknown, by: "Invited User" },
            updated: { at: expect.any(String) as unknown, by: "Invited User" },
          },
          rolled: { at: past, by: "Invited User" },
        },
      },
    });
  });
});

describe("IMDb references", () => {
  it("normalizes a mobile title URL without requesting provider data", async () => {
    const session = await authenticated();
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await request("/api/movies", session.bindings, {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: JSON.stringify({
        imdbId: "https://m.imdb.com/title/TT0117509/?ref_=fn_all_ttl_1#reviews",
        title: "IMDb-linked Movie",
      }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      movie: {
        imdb_id: "tt0117509",
        poster_path: null,
        release_date: null,
        runtime_minutes: null,
        title: "IMDb-linked Movie",
        tmdb_id: null,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows clearing an IMDb ID and rejects duplicates", async () => {
    const session = await authenticated();
    const create = (title: string, imdbId: string) =>
      request("/api/movies", session.bindings, {
        method: "POST",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({ imdbId, title }),
      });
    const first = await create("First IMDb Movie", "tt0117509");
    const firstMovie = await first.json<{
      movie: { id: string; imdb_id: string | null };
    }>();
    const duplicate = await create(
      "Duplicate IMDb Movie",
      "https://www.imdb.com/title/tt0117509/",
    );

    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({
      error: "That IMDb movie is already in the catalog",
    });

    const cleared = await request(
      `/api/movies/${firstMovie.movie.id}`,
      session.bindings,
      {
        method: "PATCH",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({ imdbId: null }),
      },
    );
    expect(await cleared.json()).toMatchObject({ movie: { imdb_id: null } });
    expect((await create("Reused IMDb Movie", "TT0117509")).status).toBe(201);
  });

  it("rejects blank IMDb references, non-IMDb hosts and non-title paths", async () => {
    const session = await authenticated();
    for (const imdbId of [
      "   ",
      "https://example.com/title/tt0117509/",
      "https://www.imdb.com/name/tt0117509/",
    ]) {
      const response = await request("/api/movies", session.bindings, {
        method: "POST",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({ imdbId, title: "Invalid IMDb Movie" }),
      });
      expect(response.status).toBe(400);
    }
  });
});

describe("TMDB routes and metadata attachment", () => {
  it("rejects anonymous production requests without calling TMDB", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const bindings = productionEnv({
      ALLOWED_EMAILS: invitedEmail,
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });

    expect(
      (await request("/api/tmdb/search?query=Mock", bindings)).status,
    ).toBe(401);
    expect((await request("/api/tmdb/movies/123", bindings)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches sanitized search results without exposing search-only IMDb data", async () => {
    const session = await authenticated({
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              id: 123,
              imdb_id: "tt1234567",
              poster_path: "/mock-poster.jpg",
              release_date: "2026-08-04",
              title: "Mock Movie",
            },
            { id: "invalid", title: "Invalid result" },
          ],
        }),
        { status: 200 },
      ),
    );

    const first = await request(
      "/api/tmdb/search?query=Mock%20Movie",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    const second = await request(
      "/api/tmdb/search?query=Mock%20Movie",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );

    expect(await first.json()).toEqual({
      results: [
        {
          id: 123,
          posterPath: "/mock-poster.jpg",
          releaseDate: "2026-08-04",
          title: "Mock Movie",
        },
      ],
    });
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const upstream = requestUrl(fetchMock.mock.calls[0][0]);
    expect(upstream.origin).toBe("https://api.themoviedb.org");
    expect(upstream.pathname).toBe("/3/search/movie");
    expect(upstream.searchParams.get("query")).toBe("Mock Movie");
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-tmdb-token",
      },
      redirect: "manual",
    });
  });

  it("follows only bounded same-origin TMDB redirects", async () => {
    const session = await authenticated({
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(null, {
          headers: {
            Location:
              "https://api.themoviedb.org/3/search/movie?query=Redirected",
          },
          status: 302,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [] }), { status: 200 }),
      );

    const redirected = await request(
      "/api/tmdb/search?query=Redirected",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );

    expect(redirected.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestUrl(fetchMock.mock.calls[1][0]).origin).toBe(
      "https://api.themoviedb.org",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      headers: { Authorization: "Bearer test-tmdb-token" },
      redirect: "manual",
    });

    fetchMock.mockReset().mockResolvedValueOnce(
      new Response(null, {
        headers: { Location: "https://example.test/collect" },
        status: 302,
      }),
    );
    const rejected = await request(
      "/api/tmdb/search?query=CrossOrigin",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toEqual({ error: "TMDB lookup failed" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches authoritative movie details", async () => {
    const session = await authenticated({
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            belongs_to_collection: {
              id: 901,
              name: "Authoritative Collection",
            },
            credits: {
              cast: [
                { id: 4, name: "Fourth Actor", order: 3 },
                { id: 1, name: "First Actor", order: 0 },
                { id: 2, name: "Second Actor", order: 1 },
                { id: 2, name: "Duplicate Actor", order: 2 },
                { id: 3, name: "Third Actor", order: 2 },
                { id: 5, name: "Fifth Actor", order: 4 },
                { id: 6, name: "Sixth Actor", order: 5 },
              ],
              crew: [
                { id: 21, job: "Director", name: "First Director" },
                { id: 22, job: "Director", name: "Second Director" },
                { id: 21, job: "Director", name: "Duplicate Director" },
                { id: 23, job: "Director", name: "Third Director" },
                { id: 24, job: "Director", name: "Fourth Director" },
                { id: 25, job: "Producer", name: "Not a Director" },
              ],
            },
            id: 201,
            poster_path: "/authoritative.jpg",
            release_date: "2026-08-05",
            runtime: 126,
            title: "Authoritative Movie",
          }),
          { status: 200 },
        ),
      ),
    );

    const first = await request("/api/tmdb/movies/201", session.bindings, {
      headers: { Cookie: session.cookie },
    });
    const second = await request("/api/tmdb/movies/201", session.bindings, {
      headers: { Cookie: session.cookie },
    });

    expect(await first.json()).toEqual({
      movie: {
        cast: [
          { id: 1, name: "First Actor" },
          { id: 2, name: "Second Actor" },
          { id: 3, name: "Third Actor" },
          { id: 4, name: "Fourth Actor" },
          { id: 5, name: "Fifth Actor" },
        ],
        collection: { id: 901, name: "Authoritative Collection" },
        directors: [
          { id: 21, name: "First Director" },
          { id: 22, name: "Second Director" },
          { id: 23, name: "Third Director" },
        ],
        id: 201,
        posterPath: "/authoritative.jpg",
        releaseDate: "2026-08-05",
        runtimeMinutes: 126,
        title: "Authoritative Movie",
      },
    });
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const upstream = requestUrl(fetchMock.mock.calls[0][0]);
    expect(upstream.searchParams.get("append_to_response")).toBe("credits");
    expect(upstream.searchParams.get("language")).toBe("en-US");

    const detailCache = await env.DB.prepare(
      "SELECT cache_key FROM tmdb_cache WHERE payload_json LIKE ?",
    )
      .bind('%"id":201%')
      .first<{ cache_key: string }>();
    assert.exists(detailCache);
    await env.DB.prepare(
      "UPDATE tmdb_cache SET payload_json = ? WHERE cache_key = ?",
    )
      .bind(
        JSON.stringify({
          collection: null,
          id: 201,
          posterPath: "/authoritative.jpg",
          releaseDate: "2026-08-05",
          title: "Authoritative Movie",
        }),
        detailCache.cache_key,
      )
      .run();
    const refreshed = await request("/api/tmdb/movies/201", session.bindings, {
      headers: { Cookie: session.cookie },
    });
    expect(await refreshed.json()).toMatchObject({
      movie: { runtimeMinutes: 126 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps configuration, rate-limit, network, and provider-body failures", async () => {
    const session = await authenticated();
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const unconfigured = await request(
      "/api/tmdb/search?query=Unconfigured",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(unconfigured.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();

    session.bindings.TMDB_READ_ACCESS_TOKEN = "test-tmdb-token";
    fetchMock.mockResolvedValueOnce(
      new Response("private provider body", {
        status: 429,
        headers: { "Retry-After": "12" },
      }),
    );
    const limited = await request(
      "/api/tmdb/search?query=Limited",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("12");
    expect(await limited.json()).toEqual({
      error: "TMDB is temporarily rate limited",
    });

    fetchMock.mockRejectedValueOnce(new Error("private network detail"));
    const unavailable = await request(
      "/api/tmdb/search?query=Unavailable",
      session.bindings,
      { headers: { Cookie: session.cookie } },
    );
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toEqual({ error: "TMDB lookup failed" });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          belongs_to_collection: null,
          id: 401,
          poster_path: null,
          release_date: "2026-08-06",
          runtime: 100,
          title: "Missing Credits",
        }),
        { status: 200 },
      ),
    );
    const malformed = await request("/api/tmdb/movies/401", session.bindings, {
      headers: { Cookie: session.cookie },
    });
    expect(malformed.status).toBe(502);
    expect(await malformed.json()).toEqual({ error: "TMDB lookup failed" });
  });

  it("uses authoritative details for attachment and rejects duplicates", async () => {
    const session = await authenticated({
      TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            belongs_to_collection: {
              id: 902,
              name: "Attached Collection",
            },
            credits: {
              cast: [
                { id: 31, name: "Lead Actor", order: 0 },
                { id: 32, name: "Second Actor", order: 1 },
              ],
              crew: [{ id: 41, job: "Director", name: "Attached Director" }],
            },
            id: 301,
            poster_path: "/authoritative.jpg",
            release_date: "2026-08-05",
            runtime: 126,
            title: "Authoritative Movie",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            belongs_to_collection: null,
            credits: { cast: [], crew: [] },
            id: 302,
            poster_path: "/refreshed.jpg",
            release_date: "2026-08-06",
            runtime: 144,
            title: "Refreshed Authoritative Movie",
          }),
          { status: 200 },
        ),
      );
    const versionWithoutTmdb = await request("/api/movies", session.bindings, {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: JSON.stringify({
        title: "Unlinked Version",
        version: "Director's Cut",
      }),
    });
    expect(versionWithoutTmdb.status).toBe(400);
    expect(await versionWithoutTmdb.json()).toEqual({
      error: "Select a TMDB movie before specifying a version",
    });
    const init = {
      method: "POST",
      headers: { Cookie: session.cookie },
      body: JSON.stringify({
        collectionName: "Broad Local Collection",
        posterPath: "/spoofed.jpg",
        releaseDate: "1900-01-01",
        title: "Spoofed title",
        tmdbId: 301,
        version: "Director's Cut",
        versionReferenceUrl: "https://example.com/cuts/301",
        versionRuntime: 139,
      }),
    };

    const created = await request("/api/movies", session.bindings, init);
    const duplicate = await request("/api/movies", session.bindings, init);
    const movie = (await created.json<{ movie: Record<string, unknown> }>())
      .movie;

    expect(created.status).toBe(201);
    expect(movie).toMatchObject({
      cast: [
        { name: "Lead Actor", tmdbId: 31 },
        { name: "Second Actor", tmdbId: 32 },
      ],
      directors: [{ name: "Attached Director", tmdbId: 41 }],
      poster_path: "/authoritative.jpg",
      release_date: "2026-08-05",
      runtime_minutes: 126,
      title: "Authoritative Movie",
      tmdb_collection_id: 902,
      tmdb_collection_name: "Attached Collection",
      tmdb_id: 301,
      version: "Director's Cut",
      version_reference_url: "https://example.com/cuts/301",
      version_runtime: 139,
    });
    expect(movie).not.toHaveProperty("tmdb_fetched_at");
    expect(movie).not.toHaveProperty("added_by");
    expect(movie).not.toHaveProperty("updated_by");
    expect(
      await env.DB.prepare(
        `SELECT movie_tmdb_data.contract_id,
                movie_tmdb_data.updated_by,
                movies.added_by,
                tmdb_collections.name AS collection_name
         FROM movie_tmdb_data
         JOIN movies ON movies.id = movie_tmdb_data.movie_id
         LEFT JOIN tmdb_collections
           ON tmdb_collections.tmdb_id = movie_tmdb_data.tmdb_collection_id
         WHERE movie_tmdb_data.movie_id = ?`,
      )
        .bind(String(movie.id))
        .first(),
    ).toEqual({
      collection_name: "Attached Collection",
      contract_id: await getTmdbMetadataContractId(),
      added_by: expect.any(String) as unknown,
      updated_by: expect.any(String) as unknown,
    });

    const publicDetail = await request(
      `/api/movies/${String(movie.id)}`,
      session.bindings,
    );
    expect(publicDetail.status).toBe(200);
    expect(await publicDetail.json()).toMatchObject({
      movie: {
        cast: [
          { name: "Lead Actor", tmdbId: 31 },
          { name: "Second Actor", tmdbId: 32 },
        ],
        directors: [{ name: "Attached Director", tmdbId: 41 }],
      },
    });

    const compactList = await (
      await request("/api/library", session.bindings)
    ).json<{ movies: Record<string, unknown>[] }>();
    const compactMovie = compactList.movies.find(
      (candidate) => candidate.id === movie.id,
    );
    expect(compactMovie).not.toHaveProperty("cast");
    expect(compactMovie).not.toHaveProperty("directors");

    await env.DB.prepare(
      `UPDATE now_showing
       SET movie_id = ?, rolled_at = ?, rolled_by = 'local-developer'
       WHERE id = 1`,
    )
      .bind(String(movie.id), past)
      .run();
    const current = await request("/api/home", session.bindings);
    expect(await current.json()).toMatchObject({
      nowShowing: {
        cast: [
          { name: "Lead Actor", tmdbId: 31 },
          { name: "Second Actor", tmdbId: 32 },
        ],
        directors: [{ name: "Attached Director", tmdbId: 41 }],
      },
    });

    const ordinaryEdit = await request(
      `/api/movies/${String(movie.id)}`,
      session.bindings,
      {
        method: "PATCH",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({ versionRuntime: 140 }),
      },
    );
    expect(await ordinaryEdit.json()).toMatchObject({
      movie: {
        cast: [
          { name: "Lead Actor", tmdbId: 31 },
          { name: "Second Actor", tmdbId: 32 },
        ],
        directors: [{ name: "Attached Director", tmdbId: 41 }],
      },
    });

    const collectionDetail = await request(
      `/api/collections/${String(movie.collection_id)}`,
      session.bindings,
    );
    expect(await collectionDetail.json()).toMatchObject({
      collection: { name: "Broad Local Collection" },
      tmdbCollections: [{ id: 902, name: "Attached Collection" }],
    });

    const staleEdit = await request(
      `/api/movies/${String(movie.id)}`,
      session.bindings,
      {
        method: "PATCH",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({
          title: "Allowed manual title",
          posterPath: "/second-spoof.jpg",
          releaseDate: "1901-01-01",
        }),
      },
    );
    expect(staleEdit.status).toBe(400);
    expect(await staleEdit.json()).toEqual({
      error: "Confirm or remove the TMDB match after changing the title",
    });

    const unlinked = await request(
      `/api/movies/${String(movie.id)}`,
      session.bindings,
      {
        method: "PATCH",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({
          title: "Allowed manual title",
          tmdbId: null,
        }),
      },
    );
    expect(await unlinked.json()).toMatchObject({
      movie: {
        cast: [],
        directors: [],
        poster_path: null,
        release_date: null,
        runtime_minutes: null,
        title: "Allowed manual title",
        tmdb_collection_id: null,
        tmdb_collection_name: null,
        tmdb_id: null,
        version: null,
        version_reference_url: null,
        version_runtime: null,
      },
    });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM movie_credits WHERE movie_id = ?",
      )
        .bind(String(movie.id))
        .first(),
    ).toEqual({ count: 0 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM tmdb_people").first(),
    ).toEqual({ count: 0 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM tmdb_collections",
      ).first(),
    ).toEqual({ count: 0 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM movie_tmdb_data WHERE movie_id = ?",
      )
        .bind(String(movie.id))
        .first(),
    ).toEqual({ count: 0 });
    expect(duplicate.status).toBe(409);

    const refreshed = await request(
      `/api/movies/${String(movie.id)}`,
      session.bindings,
      {
        method: "PATCH",
        headers: { Cookie: session.cookie },
        body: JSON.stringify({ tmdbId: 302 }),
      },
    );
    expect(await refreshed.json()).toMatchObject({
      movie: {
        cast: [],
        directors: [],
        poster_path: "/refreshed.jpg",
        release_date: "2026-08-06",
        runtime_minutes: 144,
        title: "Refreshed Authoritative Movie",
        tmdb_collection_id: null,
        tmdb_collection_name: null,
        tmdb_id: 302,
      },
    });
    const storedMetadata = await env.DB.prepare(
      `SELECT movie_tmdb_data.runtime_minutes,
              movie_tmdb_data.tmdb_collection_id,
              tmdb_collections.name AS tmdb_collection_name,
              movie_tmdb_data.tmdb_id,
              movie_tmdb_data.fetched_at
       FROM movie_tmdb_data
       LEFT JOIN tmdb_collections
         ON tmdb_collections.tmdb_id = movie_tmdb_data.tmdb_collection_id
       WHERE movie_tmdb_data.movie_id = ?`,
    )
      .bind(String(movie.id))
      .first<{
        runtime_minutes: number | null;
        tmdb_collection_id: number | null;
        tmdb_collection_name: string | null;
        fetched_at: string | null;
        tmdb_id: number | null;
      }>();
    expect(storedMetadata).toEqual({
      runtime_minutes: 144,
      tmdb_collection_id: null,
      tmdb_collection_name: null,
      fetched_at: expect.any(String) as unknown,
      tmdb_id: 302,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("production authorization boundary", () => {
  it("keeps public reads open and rejects every anonymous domain mutation", async () => {
    const bindings = productionEnv({ ALLOWED_EMAILS: invitedEmail });
    const publicReads = ["/api/library", "/api/home", "/api/auth/me"];
    for (const path of publicReads) {
      expect((await request(path, bindings)).status).toBe(200);
    }
    expect((await request("/api/tmdb-refresh/overview", bindings)).status).toBe(
      401,
    );
    expect((await request("/api/tmdb-refresh/items", bindings)).status).toBe(
      401,
    );

    const mutations: [string, string, unknown?][] = [
      ["/api/movies", "POST", { title: "Unauthorized Movie" }],
      [
        "/api/movies/00000000-0000-4000-8000-000000000001",
        "PATCH",
        { title: "Unauthorized Edit" },
      ],
      ["/api/movies/00000000-0000-4000-8000-000000000001", "DELETE"],
      [
        "/api/movies/00000000-0000-4000-8000-000000000001/rate",
        "POST",
        { phrase: "Unauthorized Rating", score: 4 },
      ],
      ["/api/roll", "POST"],
      [
        "/api/collections/00000000-0000-4000-8000-000000000001/order",
        "POST",
        { movieIds: ["00000000-0000-4000-8000-000000000001"] },
      ],
      ["/api/next", "POST"],
      ["/api/tmdb-refresh/run", "POST"],
      [
        "/api/tmdb-refresh/items/00000000-0000-4000-8000-000000000001/refetch",
        "POST",
      ],
      ["/api/tmdb-refresh/schedule", "PATCH", { enabled: false }],
    ];
    for (const [path, method, body] of mutations) {
      const response = await request(path, bindings, {
        body: body === undefined ? undefined : JSON.stringify(body),
        method,
      });
      expect(response.status).toBe(401);
    }
  });
});
