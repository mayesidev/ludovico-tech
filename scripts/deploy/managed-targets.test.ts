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
import { expect, it } from "vitest";
import example from "../../docs/target.example.json" with { type: "json" };
import { portableWorker } from "../../test/deployment-workers";
import { configFile } from "./deploy-worker";
import { isValidEnvironmentName } from "./managed-targets";
import { defaultWorkerName, developmentTarget } from "./worker-defaults";

it("allows 1 to 63 characters in an environment name starting with a lowercase letter", () => {
  expect(isValidEnvironmentName("a")).toBe(true);
  expect(isValidEnvironmentName("movie-club-2")).toBe(true);
  expect(isValidEnvironmentName("a".repeat(63))).toBe(true);
  expect(isValidEnvironmentName("a".repeat(64))).toBe(false);
  for (const name of ["", "1club", "-club", "Club", "movie_club", "movie.club"])
    expect(isValidEnvironmentName(name)).toBe(false);
});

const { worker, domain, databaseName, databaseId, environment } = example;
const identity = { worker, domain, databaseName, databaseId, environment };

function registerTarget(root: string, name: string, entry = identity) {
  for (const path of [
    "scripts/deploy",
    "scripts/d1",
    "src/shared/credits.ts",
    "cloudflare.config.ts",
  ])
    cpSync(path, join(root, path), { recursive: true });
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "junction");
  const targets = join(root, "deployments");
  mkdirSync(targets);
  writeFileSync(
    join(targets, "managed.json"),
    JSON.stringify({ [name]: { ...entry, bootstrap: false } }),
  );
  return join(targets, `${name}.json`);
}

function listTargets(cwd: string) {
  return spawnSync(
    process.execPath,
    ["scripts/deploy/validate-cloudflare-config.ts", "--list"],
    { cwd, encoding: "utf8" },
  );
}

it.each(["2026-festival", "a".repeat(64), "development", "managed", "list"])(
  "rejects the invalid or reserved target name %s before listing targets",
  (name) => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "managed-target-"));
    registerTarget(workspace.path, name);
    const result = listTargets(workspace.path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Invalid managed deployment names");
    expect(result.stdout).toBe("");
  },
);

it.each([defaultWorkerName, developmentTarget.worker])(
  "rejects a managed target that reuses the reserved Worker name %s",
  (name) => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "managed-target-"));
    const entry = { ...identity, worker: name };
    const target = registerTarget(workspace.path, "cinema", entry);
    writeFileSync(target, JSON.stringify(entry));
    const result = listTargets(workspace.path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("distinct Workers and domains");
    expect(result.stdout).toBe("");
  },
);

it("directs registry Credits settings to the individual target file", () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "managed-target-"));
  const target = registerTarget(workspace.path, "cinema", example);
  writeFileSync(target, JSON.stringify(identity));
  const result = listTargets(workspace.path);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Set creditsDescription in deployments/cinema.json",
  );
  expect(result.stdout).toBe("");
});

it("configures an independently named target and rejects an unapproved D1 change", () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "managed-target-"));
  const root = workspace.path;
  const target = registerTarget(root, "cinema");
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
        "--backfill-by-uuid",
      ],
      { cwd: root, encoding: "utf8", env: { RELEASE_DIR: release } },
    );

  const result = configure();
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe(example.databaseId);
  expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
    name: example.worker,
    domains: [example.domain],
    env: {
      DB: { name: example.databaseName, id: example.databaseId },
      CREDITS_DESCRIPTION: { type: "json", value: example.creditsDescription },
    },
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
