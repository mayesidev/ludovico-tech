import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { test as base, expect } from "@playwright/test";
import { createServer } from "vite";
import { localDatabaseId } from "../cloudflare.config";

const exec = promisify(execFile);
const cf = fileURLToPath(
  new URL("bin/cf", import.meta.resolve("cf/package.json")),
);

export const test = base.extend<
  Record<never, never>,
  { workerDirectory: string }
>({
  workerDirectory: [
    async ({ browserName }, provide) => {
      const directory = await mkdtemp(
        join(tmpdir(), `ludovico-tech-e2e-${browserName}-`),
      );
      try {
        await exec(process.execPath, [
          cf,
          "d1",
          "migrations",
          "apply",
          localDatabaseId,
          "--local",
          "--persist-to",
          join(directory, "template"),
        ]);
        await provide(directory);
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
    { scope: "worker", timeout: 120_000 },
  ],

  baseURL: [
    async ({ workerDirectory }, provide) => {
      const stateDirectory = await mkdtemp(join(workerDirectory, "test-"));
      const serverEnvironment = {
        E2E_NETWORK_DISABLED: "1",
        E2E_STATE_DIR: stateDirectory,
      };
      const previousEnvironment = Object.entries(serverEnvironment).map(
        ([name]) => [name, process.env[name]] as const,
      );
      Object.assign(process.env, serverEnvironment);
      try {
        // Every test opens a private copy of the migrated database.
        await cp(join(workerDirectory, "template"), stateDirectory, {
          recursive: true,
        });
        const server = await createServer({
          mode: "dev",
          experimental: { bundledDev: true },
          cacheDir: join(workerDirectory, "vite-cache"),
          logLevel: "error",
          server: { host: "127.0.0.1", port: 0, ws: false },
        });
        try {
          await server.listen();
          const [url] = server.resolvedUrls?.local ?? [];
          if (!url) throw new Error("The Playwright app server has no URL");
          await provide(url);
        } finally {
          await server.close();
        }
      } finally {
        for (const [name, value] of previousEnvironment) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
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
