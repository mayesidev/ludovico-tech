import { cloudflare } from "@cloudflare/vite-plugin";
import assert from "node:assert/strict";
import { join } from "node:path";
import { preview } from "vite";
import {
  isDeploymentTarget,
  managedTargets,
} from "../deploy/managed-config.ts";

const [, , root, target] = process.argv;
assert(isDeploymentTarget(target), "Expected a managed deployment target");
const config = managedTargets[target];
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
    "creditsDescription" in config ? config.creditsDescription : undefined,
    `Credits do not match the ${target} deployment`,
  );

  if (target === "staging") {
    const library = await request("/api/library?page=1&pageSize=25");
    assert.deepEqual((await library.json<{ movies: unknown[] }>()).movies, []);
  }
} finally {
  await server.close();
}
