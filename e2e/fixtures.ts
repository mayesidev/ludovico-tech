import { cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import { test as base, expect } from "@playwright/test";
import { preview } from "vite";

export const test = base.extend({
  baseURL: [
    async ({ browserName }, provide) => {
      const root = process.env.E2E_BUILD_DIR;
      if (!root) throw new Error("Missing Playwright build directory");
      const stateDirectory = await mkdtemp(join(root, `${browserName}-`));
      try {
        // Share the built application, but give every test a private migrated database.
        await cp(join(root, "template"), stateDirectory, { recursive: true });
        const server = await preview({
          root,
          configFile: false,
          envDir: false,
          publicDir: false,
          logLevel: "error",
          plugins: [
            cloudflare({
              inspectorPort: false,
              remoteBindings: false,
              persistState: { path: stateDirectory },
            }),
          ],
          preview: { host: "127.0.0.1", port: 0 },
        });
        try {
          const [url] = server.resolvedUrls?.local ?? [];
          if (!url) throw new Error("The Playwright app server has no URL");
          await provide(url);
        } finally {
          await server.close();
        }
      } finally {
        await rm(stateDirectory, { force: true, recursive: true });
      }
    },
    { scope: "test", timeout: 120_000 },
  ],

  context: async ({ baseURL, context }, provide) => {
    const origin = new URL(baseURL ?? "").origin;
    await context.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    );
    await provide(context);
  },
});

export { expect };
