import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import example from "../../docs/target.example.json" with { type: "json" };
import { portableWorker } from "../../test/deployment-workers";
import { configFile } from "./deploy-worker";

it("configures an independently named target and rejects an unapproved D1 change", () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "managed-target-"));
  const root = workspace.path;
  for (const path of ["scripts/deploy", "scripts/d1", "cloudflare.config.ts"])
    cpSync(path, join(root, path), { recursive: true });
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "junction");
  const targets = join(root, "deployments");
  mkdirSync(targets);
  writeFileSync(
    join(targets, "managed.json"),
    JSON.stringify({ cinema: { ...example, bootstrap: false } }),
  );
  const target = join(targets, "cinema.json");
  writeFileSync(target, JSON.stringify(example));

  const release = join(root, "release");
  const config = join(release, configFile);
  mkdirSync(dirname(config), { recursive: true });
  const original = JSON.stringify(portableWorker());
  writeFileSync(config, original);
  const configure = () =>
    spawnSync(
      process.execPath,
      [
        "scripts/deploy/managed-worker.ts",
        "configure",
        "cinema",
        "--github-env",
      ],
      { cwd: root, encoding: "utf8", env: { RELEASE_DIR: release } },
    );

  const result = configure();
  expect(result.status).toBe(0);
  expect(parseEnv(result.stdout)).toEqual({
    DEPLOYMENT_DATABASE_ID: example.databaseId,
    DEPLOYMENT_DATABASE_NAME: example.databaseName,
  });
  expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
    name: example.worker,
    domains: [example.domain],
    env: { DB: { name: example.databaseName, id: example.databaseId } },
  });

  writeFileSync(config, original);
  writeFileSync(
    target,
    JSON.stringify({
      ...example,
      databaseId: "00000000-0000-4000-8000-000000000003",
    }),
  );
  const swapped = configure();
  expect(swapped.status).toBe(1);
  expect(swapped.stderr).toContain("D1 database ID does not match cinema");
  expect(swapped.stdout).toBe("");
  expect(readFileSync(config, "utf8")).toBe(original);
});
