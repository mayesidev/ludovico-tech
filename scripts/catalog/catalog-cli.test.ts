import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempDisposableSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { deploymentWorkers } from "../../test/deployment-workers";
import {
  developmentEnvironment,
  developmentTarget,
} from "../deploy/worker-defaults";

it.each([
  ["import-catalog.ts", "--csv", "private.csv"],
  ["backfill-collection-names.ts", "--execute"],
])(
  "%s reports a registry failure for valid local arguments",
  (script, ...args) => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "catalog-cli-"));
    const cwd = workspace.path;
    for (const path of [
      "scripts",
      "src/shared",
      "cloudflare.config.ts",
      "deployments",
      "package.json",
    ])
      cpSync(path, join(cwd, path), { recursive: true });
    symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "junction");
    const { bootstrap, ...identity } = deploymentWorkers.production;
    const production = {
      ...identity,
      databaseId: deploymentWorkers.staging.databaseId,
    };
    writeFileSync(
      join(cwd, "deployments/production.json"),
      JSON.stringify(production),
    );
    writeFileSync(
      join(cwd, "deployments/managed.json"),
      JSON.stringify({
        ...deploymentWorkers,
        production: { ...production, bootstrap },
      }),
    );
    writeFileSync(join(cwd, "private.csv"), "title\nPrivate title\n");
    const state = join(cwd, "state");
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        `scripts/catalog/${script}`,
        "--environment",
        developmentEnvironment,
        "--database",
        developmentTarget.databaseId,
        "--persist-to",
        state,
        ...args,
      ],
      { cwd, encoding: "utf8" },
    );
    expect(result.stderr.trim()).toBe(
      "Target configuration validation failed. Run pnpm config:check for details.",
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(existsSync(state)).toBe(false);
  },
);
