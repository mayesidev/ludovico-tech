import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { portableWorker } from "../test/deployment-workers";
import { workerSettings } from "./deploy-worker";

const directories: string[] = [];
const output = ".cloudflare/output/v1";
const worker = `${output}/workers/default`;
const script = resolve("scripts/release-bundle.sh");
const independent = {
  worker: "neighborhood-cinema",
  domain: "screenings.example.org",
  databaseName: "shared_catalog",
  databaseId: "2874d705-4fb5-4117-a271-b549f106932c",
  environment: "production",
};

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const scaffold = () => {
  const directory = mkdtempSync(join(tmpdir(), "release-bundle-test-"));
  directories.push(directory);
  for (const path of [
    `${worker}/assets`,
    `${worker}/bundle`,
    "docs",
    "migrations",
  ]) {
    mkdirSync(join(directory, path), { recursive: true });
  }
  const built = portableWorker();
  writeFileSync(
    join(directory, `${worker}/worker.config.json`),
    JSON.stringify(built),
  );
  writeFileSync(
    join(directory, `${output}/config.json`),
    '{"buildContext":{"mode":"production","isPreview":false}}',
  );
  writeFileSync(
    join(directory, `${worker}/bundle/index.js`),
    "export default {};",
  );
  writeFileSync(
    join(directory, `${worker}/bundle/additional.wasm`),
    "module bytes",
  );
  writeFileSync(
    join(directory, `${worker}/assets/index.html`),
    "<title>Example</title>",
  );
  writeFileSync(join(directory, "migrations/0001_schema.sql"), "SELECT 1;");
  writeFileSync(join(directory, "pnpm-lock.yaml"), "lockfileVersion: '9.0'");
  writeFileSync(join(directory, "docs/deploy-release.md"), "# Deployment");
  const runGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: directory, encoding: "utf8" });
  runGit("init", "--quiet", "--object-format=sha1");
  runGit(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "Release fixture",
  );
  const sha = runGit("rev-parse", "HEAD").trim();
  runGit("tag", "v1.0.0");
  const archive = join(directory, "archive.tar.gz");
  const destination = join(directory, "unpacked");
  const bundle = (...args: string[]) =>
    execFileSync("bash", [script, ...args], {
      cwd: directory,
      encoding: "utf8",
      stdio: "pipe",
    });
  return {
    archive,
    bundle,
    destination,
    directory,
    manifest: built.manifest,
    sha,
  };
};

describe("portable release bundle", () => {
  it.each([true, false])(
    "makes the package available only after successful verification (%s)",
    (trusted) => {
      const { directory, archive, bundle, sha } = scaffold();
      bundle("pack", archive);
      symlinkSync(resolve("scripts"), join(directory, "scripts"), "dir");
      const envFile = join(directory, "github-env");
      const result = spawnSync(
        "bash",
        [
          "-ec",
          `
      gh() {
        case "$1 $2" in
          'api '*) echo '{"tag_name":"v1.0.0","draft":false,"prerelease":false}' ;;
          'release download')
            while [[ $# -gt 0 && $1 != --dir ]]; do shift; done
            cp archive.tar.gz "$2/ludovico-tech-worker.tar.gz" ;;
          'attestation verify') shift 2; printf '%s\\0' "$@" > policy; return "$VERIFY_STATUS" ;;
          *) return 2 ;;
        esac
      }
      export -f gh
      bash scripts/release-bundle.sh download
    `,
        ],
        {
          cwd: directory,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            RELEASE_TAG: "v1.0.0",
            GITHUB_REPOSITORY: "owner/app",
            RUNNER_TEMP: directory,
            GITHUB_ENV: envFile,
            VERIFY_STATUS: trusted ? "0" : "42",
          },
        },
      );
      expect(result.status).toBe(trusted ? 0 : 42);
      const { positionals, values } = parseArgs({
        args: readFileSync(join(directory, "policy"), "utf8")
          .split("\0")
          .slice(0, -1),
        allowPositionals: true,
        options: {
          repo: { type: "string" },
          "signer-workflow": { type: "string" },
          "source-ref": { type: "string" },
          "source-digest": { type: "string" },
          "deny-self-hosted-runners": { type: "boolean" },
        },
      });
      expect(values).toMatchObject({
        repo: "owner/app",
        "signer-workflow": "owner/app/.github/workflows/ci.yml",
        "source-ref": "refs/heads/main",
        "source-digest": sha,
        "deny-self-hosted-runners": true,
      });
      expect(readFileSync(positionals[0])).toEqual(readFileSync(archive));
      expect(existsSync(envFile)).toBe(trusted);
      if (!trusted) return;
      const env = parseEnv(readFileSync(envFile, "utf8"));
      expect(env.RELEASE_SHA).toBe(sha);
      expect(
        readFileSync(
          join(env.RELEASE_DIR!, "migrations/0001_schema.sql"),
          "utf8",
        ),
      ).toBe("SELECT 1;");
    },
  );

  it("refuses to unpack a release built from a different commit", () => {
    const { archive, bundle, destination } = scaffold();
    bundle("pack", archive);
    expect(() =>
      bundle("unpack", archive, destination, "f".repeat(40)),
    ).toThrow("does not match");
    expect(existsSync(destination)).toBe(false);
  });

  const independentRelease = () => {
    const { archive, bundle, destination, directory, manifest, sha } =
      scaffold();
    bundle("pack", archive);
    mkdirSync(destination);
    execFileSync("tar", ["-xzf", archive, "-C", destination]);
    const target = join(directory, "target.json");
    writeFileSync(target, JSON.stringify(independent));
    writeFileSync(
      join(directory, "cf"),
      `#!/bin/sh
set -e
printf '%s\\n' "$@" > "$CAPTURE"
cat ${worker}/worker.config.json
`,
      { mode: 0o700 },
    );
    const capture = join(directory, "arguments");
    const run = (action: string, ...args: string[]) =>
      execFileSync(
        process.execPath,
        [join(destination, "deploy-worker.ts"), action, target, ...args],
        {
          cwd: directory,
          env: { PATH: `${directory}:/usr/bin:/bin`, CAPTURE: capture },
          encoding: "utf8",
          stdio: "pipe",
        },
      );
    expect(run("configure").trim()).toBe(independent.databaseId);
    const config = join(destination, worker, "worker.config.json");
    return {
      directory,
      destination,
      run,
      config,
      capture,
      target,
      manifest,
      sha,
    };
  };

  it("deploys an independent Worker from the archive without project files or dependencies", () => {
    const { directory, destination, run, config, capture, manifest, sha } =
      independentRelease();
    const configured = readFileSync(config, "utf8");
    for (const maintenance of [true, false]) {
      const deployed = run(
        "deploy",
        "--tag",
        "v1.2.3",
        "--dry-run",
        ...(maintenance ? ["--maintenance"] : []),
      );
      expect(JSON.parse(deployed)).toMatchObject({
        name: independent.worker,
        domains: [independent.domain],
        manifest,
        env: {
          DB: {
            type: "d1",
            name: independent.databaseName,
            id: independent.databaseId,
          },
          APP_VERSION: { value: "v1.2.3" },
          GIT_SHA: { value: sha },
          APP_ENV: { value: "production" },
          AUTH_MODE: { value: "google" },
          MAINTENANCE_MODE: { value: String(maintenance) },
        },
      });
      expect(readFileSync(capture, "utf8").trim().split("\n")).toEqual([
        "deploy",
        "--prebuilt",
        "--no-provision",
        "--dry-run",
      ]);
      expect(readFileSync(config, "utf8")).toBe(configured);
    }
    for (const path of [
      `${worker}/bundle/index.js`,
      `${worker}/bundle/additional.wasm`,
      `${worker}/assets/index.html`,
      `${output}/config.json`,
      "migrations/0001_schema.sql",
      "pnpm-lock.yaml",
    ]) {
      expect(readFileSync(join(destination, path))).toEqual(
        readFileSync(join(directory, path)),
      );
    }
  });

  it("blocks a target change after configuration before invoking cf", () => {
    const { run, target, capture } = independentRelease();
    writeFileSync(
      target,
      JSON.stringify({
        ...independent,
        databaseId: "bbbbbbbb-0000-4000-8000-000000000002",
      }),
    );
    expect(() => run("deploy", "--tag", "v1.2.3", "--dry-run")).toThrow(
      "does not match the trusted target",
    );
    expect(existsSync(capture)).toBe(false);
  });

  it("only passes the declared secrets by file and never as Worker variables", () => {
    const { directory, run, capture } = independentRelease();
    const file = join(directory, "secrets.json");
    const deploy = () =>
      run("deploy", "--tag", "v1.2.3", "--secrets-file", file, "--dry-run");
    const secrets = {
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "private-credential",
      GOOGLE_REDIRECT_URI: `https://${independent.domain}/api/auth/google/callback`,
      ALLOWED_EMAILS: "member@example.org",
      TMDB_READ_ACCESS_TOKEN: "private-token",
    };
    writeFileSync(file, JSON.stringify({ ...secrets, DB: "other-db" }));
    expect(deploy).toThrow("only these nonempty secrets");
    expect(existsSync(capture)).toBe(false);
    writeFileSync(file, JSON.stringify(secrets));
    const deployed = deploy();
    expect(deployed).not.toContain(secrets.GOOGLE_CLIENT_SECRET);
    expect(deployed).not.toContain(secrets.TMDB_READ_ACCESS_TOKEN);
    expect(readFileSync(capture, "utf8").trim().split("\n")).toEqual([
      "deploy",
      "--prebuilt",
      "--no-provision",
      "--secrets-file",
      file,
      "--dry-run",
    ]);
  });

  it.each([
    { environment: "development" },
    { databaseId: "not-a-uuid" },
    { domain: "example.org/path" },
    { worker: "../unsafe" },
    { databaseName: "" },
    { env: { AUTH_MODE: "development" } },
  ])("rejects unsafe target overrides %j", (overrides) => {
    expect(() => workerSettings({ ...independent, ...overrides })).toThrow();
  });

  it.each([".dev.vars", "symlink"])(
    "rejects a private or special output entry (%s)",
    (name) => {
      const { archive, bundle, directory } = scaffold();
      const path = join(directory, worker, "assets", name);
      if (name === "symlink") symlinkSync("index.html", path);
      else writeFileSync(path, "PRIVATE_VALUE=example");
      expect(() => bundle("pack", archive)).toThrow(
        "environment file or special entry",
      );
      expect(existsSync(archive)).toBe(false);
    },
  );
});
