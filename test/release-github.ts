import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

// Persist GitHub state across independent Release job attempts. No network.
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/repos\/owner\/app\//, "");
  const method = request.method;
  if (method !== "GET") appendFileSync("writes", method + "\n");
  const release = JSON.parse(readFileSync("release.json", "utf8")) as {
    draft: boolean;
    assets: object[];
  } | null;
  const save = (value: object) =>
    writeFileSync("release.json", JSON.stringify(value));
  if (url.hostname === "api.github.com") {
    if (method === "GET" && path === "git/ref/tags/v1.0.0")
      return Response.json({
        object: { type: "commit", sha: process.env.REMOTE_SHA },
      });
    if (method === "GET" && path === "releases/tags/v1.0.0")
      return release && !release.draft
        ? Response.json(release)
        : new Response(null, { status: 404 });
    if (method === "GET" && path === "releases")
      return Response.json(release ? [release] : []);
    if (method === "POST" && path === "releases" && !release) {
      const draft = {
        ...(await request.json<object>()),
        id: 7,
        assets: [],
        author: { login: "github-actions[bot]" },
        prerelease: false,
      };
      save(draft);
      return Response.json(draft, { status: 201 });
    }
    if (release && path === "releases/7") {
      if (method === "GET") return Response.json(release);
      if (method === "PATCH") {
        if (process.env.FAIL === "publish")
          return new Response(null, { status: 503 });
        Object.assign(release, await request.json<object>());
        save(release);
        return Response.json(release);
      }
    }
    if (release && method === "DELETE" && path === "releases/assets/42") {
      save({ ...release, assets: [] });
      return new Response(null, { status: 204 });
    }
  }
  if (
    release &&
    method === "POST" &&
    url.hostname === "uploads.github.com" &&
    path === "releases/7/assets"
  ) {
    if (process.env.FAIL === "upload")
      return new Response(null, { status: 502 });
    if (release.assets.length) return new Response(null, { status: 422 });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (process.env.FAIL === "digest") bytes[0] ^= 1;
    writeFileSync("uploaded", bytes);
    const asset = {
      id: 43,
      name: url.searchParams.get("name"),
      state: "uploaded",
      size: bytes.length,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    };
    release.assets.push(asset);
    save(release);
    return Response.json(asset, { status: 201 });
  }
  throw new Error(`Unexpected GitHub request ${method} ${url}`);
};
