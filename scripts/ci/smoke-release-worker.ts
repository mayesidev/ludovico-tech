import { cloudflare } from "@cloudflare/vite-plugin";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { preview } from "vite";

const [, , root, targetFile, checkLibrary] = process.argv;
assert(root && targetFile, "Expected a release directory and target JSON file");
assert(checkLibrary === undefined || checkLibrary === "--check-library");
const config = JSON.parse(readFileSync(targetFile, "utf8")) as {
  creditsDescription?: unknown;
};
const server = await preview({
  root,
  configFile: false,
  envDir: false,
  publicDir: false,
  plugins: [
    cloudflare({
      inspectorPort: false,
      remoteBindings: false,
      persistState: { path: join(root, "state") },
    }),
  ],
  preview: { host: "127.0.0.1", port: 0 },
});

try {
  const origin = server.resolvedUrls?.local[0];
  assert(origin, "Missing local preview URL");
  const request = async (path: string) => {
    const url = new URL(path, origin);
    assert.equal(url.origin, new URL(origin).origin);
    const response = await fetch(url, { redirect: "error" });
    assert.equal(response.status, 200, path);
    return response;
  };
  const page = await (await request("/")).text();
  const script = /<script\b[^>]*\bsrc="([^"]+)"/i.exec(page)?.[1];
  assert(script, "Missing application entry point");
  const client = await request(script);
  assert.match(client.headers.get("content-type") ?? "", /javascript/);
  const credits = await request("/api/credits");
  const { description } = await credits.json<{ description?: unknown }>();
  assert.deepEqual(
    description,
    config.creditsDescription,
    `Credits do not match ${targetFile}`,
  );

  if (checkLibrary) {
    const library = await request("/api/library?page=1&pageSize=25");
    assert.deepEqual((await library.json<{ movies: unknown[] }>()).movies, []);
  }
} finally {
  await server.close();
}
