import { execFile } from "node:child_process";
import { copyFile, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createBuilder } from "vite";
import { localDatabaseId } from "../cloudflare.config";

const exec = promisify(execFile);
const cf = fileURLToPath(
  new URL("bin/cf", import.meta.resolve("cf/package.json")),
);

export default async function setup() {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), "ludovico-tech-e2e-"),
  );
  const cleanup = () => rm(root, { force: true, recursive: true });
  try {
    // Build outside the checkout so Cloudflare can't overwrite the release bundle.
    await copyFile("index.html", join(root, "index.html"));
    for (const path of [
      "cloudflare.config.ts",
      "node_modules",
      "public",
      "src",
    ]) {
      await symlink(resolve(path), join(root, path));
    }
    process.env.E2E_BUILD_DIR = root;
    process.env.E2E_NETWORK_DISABLED = "1";
    const builder = await createBuilder({
      root,
      mode: "dev",
      configFile: resolve("vite.config.ts"),
      envDir: false,
      logLevel: "error",
    });
    await builder.buildApp();

    await exec(process.execPath, [
      cf,
      "d1",
      "migrations",
      "apply",
      localDatabaseId,
      "--local",
      "--persist-to",
      join(root, "template"),
    ]);
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
