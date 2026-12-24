import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCatalogDatabase } from "../../test/catalog-database";
import { portableWorker } from "../../test/deployment-workers";
import {
  maxWorkerVariableBytes,
  workerSettings,
} from "../deploy/deploy-worker";

const directories: string[] = [];
const output = ".cloudflare/output/v1";
const worker = `${output}/workers/default`;
const script = resolve("scripts/release/release-bundle.sh");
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
  cpSync("migrations", join(directory, "migrations"), { recursive: true });
  cpSync(".node-version", join(directory, ".node-version"));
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
    runGit,
    manifest: built.manifest,
    sha,
  };
};

describe("retrying release publication", () => {
  const asset = "ludovico-tech-worker.tar.gz";
  const draft = {
    id: 7,
    name: "v1.0.0",
    tag_name: "v1.0.0",
    target_commitish: "main",
    author: { login: "github-actions[bot]" },
    draft: true,
    prerelease: false,
    body: "Original semantic-release notes",
    assets: [],
  };

  const retry = (initial: object | null = draft) => {
    const { directory, sha, runGit } = scaffold();
    const file = (name: string) => join(directory, name);
    mkdirSync(file("dist/release-assets"), { recursive: true });
    const archive = file("dist/release-assets/" + asset);
    writeFileSync(file("commit"), sha + "\n");
    execFileSync("tar", ["-czf", archive, "-C", directory, "commit"]);
    symlinkSync(resolve("scripts"), file("scripts"), "dir");
    writeFileSync(file("release.json"), JSON.stringify(initial));
    writeFileSync(file("writes"), "");
    const publish = (env: Record<string, string> = {}) =>
      execFileSync(
        "bash",
        [
          "-ec",
          `
        gh() { [[ "$1 $2" == "attestation verify" && "$FAIL" != attestation ]]; }
        # On a tagged commit semantic-release exits successfully without publishing.
        pnpm() { [[ "$1 $2" == "exec semantic-release" ]]; }
        export -f gh pnpm
        bash scripts/release/release-bundle.sh publish "$SHA"
      `,
        ],
        {
          cwd: directory,
          stdio: "pipe",
          env: {
            PATH: process.env.PATH,
            NODE_OPTIONS: "--import=" + resolve("test/release-github.ts"),
            SHA: sha,
            REMOTE_SHA: sha,
            FAIL: "",
            GITHUB_REPOSITORY: "owner/app",
            GITHUB_TOKEN: "test-token",
            ...env,
          },
        },
      );
    return {
      publish,
      runGit,
      sha,
      release: () =>
        JSON.parse(readFileSync(file("release.json"), "utf8")) as unknown,
      writes: () => readFileSync(file("writes"), "utf8"),
      uploaded: () => readFileSync(file("uploaded")),
      bytes: readFileSync(archive),
    };
  };

  it("finishes the original draft after an upload failure and leaves subsequent retries read-only", () => {
    const job = retry();
    expect(() => job.publish({ FAIL: "upload" })).toThrow("502");
    expect(job.release()).toEqual(draft);
    job.publish();
    expect(job.uploaded()).toEqual(job.bytes);
    expect(job.release()).toMatchObject({
      ...draft,
      draft: false,
      assets: [{ name: asset, state: "uploaded" }],
    });
    const writes = job.writes();
    job.publish();
    expect(job.writes()).toBe(writes);
  });

  it("replaces only an empty interrupted upload and reuses the verified upload if publishing fails", () => {
    const job = retry({
      ...draft,
      assets: [{ name: asset, id: 42, state: "starter", size: 0 }],
    });
    expect(() => job.publish({ FAIL: "publish" })).toThrow("503");
    expect(job.release()).toMatchObject({
      draft: true,
      assets: [{ name: asset, state: "uploaded" }],
    });
    const writes = job.writes();
    job.publish();
    expect(job.release()).toMatchObject({ draft: false });
    expect(job.writes().slice(writes.length)).toBe("PATCH\n");
  });

  it("requires semantic-release evidence to recreate a missing draft for a tagged commit", () => {
    const job = retry(null);
    expect(() => job.publish()).toThrow(
      "Missing or invalid semantic-release note",
    );
    expect(job.writes()).toBe("");
    job.runGit(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "notes",
      "--ref=semantic-release-v1.0.0",
      "add",
      "-m",
      '{"channels":[null]}',
      job.sha,
    );
    job.publish();
    expect(job.release()).toMatchObject({
      tag_name: "v1.0.0",
      target_commitish: job.sha,
      draft: false,
    });
    expect(job.uploaded()).toEqual(job.bytes);
  });

  it("never writes for an untrusted package, a moved tag, or a commit without a release", () => {
    const job = retry();
    expect(() => job.publish({ FAIL: "attestation" })).toThrow();
    expect(() => job.publish({ REMOTE_SHA: "0".repeat(40) })).toThrow(
      "Remote tag",
    );
    job.runGit("tag", "-d", "v1.0.0");
    job.publish();
    expect(job.writes()).toBe("");
  });

  it("leaves a same-size upload with a different digest unpublished and untouched on retry", () => {
    const job = retry();
    expect(() => job.publish({ FAIL: "digest" })).toThrow("verified archive");
    expect(job.release()).toMatchObject({
      draft: true,
      assets: [{ size: job.bytes.length }],
    });
    const writes = job.writes();
    expect(() => job.publish()).toThrow("verified archive");
    expect(job.writes()).toBe(writes);
  });

  it.each([
    ["another author's draft", { author: { login: "someone" } }],
    ["a published release missing its archive", { draft: false }],
    [
      "a nonempty interrupted upload",
      { assets: [{ name: asset, id: 42, state: "starter", size: 10 }] },
    ],
  ])("refuses to modify %s", (_, changes) => {
    const job = retry({ ...draft, ...changes });
    expect(() => job.publish()).toThrow(
      /unexpected draft|verified archive|partial release asset/,
    );
    expect(job.writes()).toBe("");
  });
});

describe("portable release bundle", () => {
  it("ships the project license and complete notices for the client, Worker and deployment tool", () => {
    const { archive, bundle } = scaffold();
    bundle("pack", archive);
    const extract = (path: string) =>
      execFileSync("tar", ["-xOzf", archive, path], { encoding: "utf8" });
    expect(extract("LICENSE")).toEqual(readFileSync("LICENSE", "utf8"));
    const notices = extract("THIRD-PARTY-NOTICES.txt");
    for (const name of [
      "react",
      "hono",
      "lucide-react",
      "class-variance-authority",
      "zod",
      "tailwindcss",
    ]) {
      // Several React packages share identical license text.
      expect(notices).toMatch(new RegExp(`^${name}@`, "m"));
      expect(notices).toContain(
        readFileSync(join("node_modules", name, "LICENSE"), "utf8").trim(),
      );
    }
    expect(notices).toContain("@hono/zod-validator");
    expect(notices).toContain(
      readFileSync(
        "scripts/release/licenses/hono-middleware.LICENSE",
        "utf8",
      ).trim(),
    );
  });

  it("reproduces the archive after a fresh checkout changes timestamps", () => {
    const { directory, archive, bundle } = scaffold();
    bundle("pack", archive);
    const original = readFileSync(archive);
    utimesSync(join(directory, worker, "bundle/index.js"), 1, 1);
    utimesSync(join(directory, "migrations"), 2, 2);
    bundle("pack", archive);
    expect(readFileSync(archive).equals(original)).toBe(true);
  });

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
      bash scripts/release/release-bundle.sh download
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
          join(env.RELEASE_DIR!, "migrations/0001_initial.sql"),
          "utf8",
        ),
      ).toBe(readFileSync("migrations/0001_initial.sql", "utf8"));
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

  const unpackIndependentRelease = () => {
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
diff -r "$ORIGINAL/${worker}/bundle" "${worker}/bundle"
diff -r "$ORIGINAL/${worker}/assets" "${worker}/assets"
cmp "$ORIGINAL/${output}/config.json" "${output}/config.json"
cat ${worker}/worker.config.json
`,
      { mode: 0o700 },
    );
    const capture = join(directory, "arguments");
    const run = (action: string, ...args: string[]) =>
      execFileSync(
        process.execPath,
        [join(destination, "deploy-worker.mjs"), action, target, ...args],
        {
          cwd: directory,
          env: {
            PATH: `${directory}:/usr/bin:/bin`,
            CAPTURE: capture,
            ORIGINAL: directory,
          },
          encoding: "utf8",
          stdio: "pipe",
        },
      );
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

  const independentRelease = () => {
    const release = unpackIndependentRelease();
    expect(release.run("configure").trim()).toBe(independent.databaseId);
    return release;
  };

  it("passes unchanged Worker modules and assets to cf for maintenance and activation from the archive alone", () => {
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
        compatibilityDate: "2026-01-15",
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
      ".node-version",
      "migrations/0001_initial.sql",
      "pnpm-lock.yaml",
    ]) {
      expect(readFileSync(join(destination, path))).toEqual(
        readFileSync(join(directory, path)),
      );
    }
  });

  const standaloneBackfill = () => {
    const { directory, destination, target } = independentRelease();
    const account = "a".repeat(32);
    const run = (id = independent.databaseId) =>
      execFileSync(
        process.execPath,
        [
          "--import",
          resolve("test/release-d1.ts"),
          join(destination, "deploy-worker.mjs"),
          "backfill",
          target,
          "--execute",
          id,
        ],
        {
          cwd: directory,
          encoding: "utf8",
          stdio: "pipe",
          env: {
            CLOUDFLARE_ACCOUNT_ID: account,
            CLOUDFLARE_API_TOKEN: "test-token",
            TEST_D1_URL: `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${independent.databaseId}/query`,
          },
        },
      );
    return {
      run,
      target,
      destination,
      database: createCatalogDatabase(join(directory, "catalog.sqlite")),
    };
  };

  it.each([false, true])(
    "finishes an independent backfill and safely retries (existing catalog: %s)",
    (existing) => {
      const release = standaloneBackfill();
      using database = release.database;
      if (existing)
        database.exec(`INSERT INTO collections (id, name, name_key, created_at, updated_at) VALUES
          ('first', '東宝', '', '2026-01-01', '2026-01-01'),
          ('second', 'Москва Saga', 'saga', '2026-01-01', '2026-01-01')`);
      expect(release.run()).toContain(`(${existing ? 2 : 0} updated)`);
      expect(
        database
          .prepare("SELECT completed FROM collection_name_backfill")
          .get(),
      ).toEqual({ completed: 1 });
      expect(
        database
          .prepare("SELECT id, name_key FROM collections ORDER BY id")
          .all(),
      ).toEqual(
        existing
          ? [
              { id: "first", name_key: "東宝" },
              { id: "second", name_key: "москва saga" },
            ]
          : [],
      );
      expect(release.run()).toContain("already verified");
    },
  );

  it("refuses a different D1 identity, active refresh or mismatched package before writing", () => {
    const release = standaloneBackfill();
    using database = release.database;
    const other = "bbbbbbbb-0000-4000-8000-000000000002";
    expect(() => release.run(other)).toThrow("Confirmed D1 UUID");
    database.exec(
      "UPDATE tmdb_refresh_schedule SET lease_expires_at = '2099-01-01'",
    );
    expect(() => release.run()).toThrow("no active lease");
    database.exec("UPDATE tmdb_refresh_schedule SET lease_expires_at = NULL");
    writeFileSync(
      join(release.destination, "migrations/9999_pending.sql"),
      "SELECT 1;",
    );
    expect(() => release.run()).toThrow("pending release migration");
    writeFileSync(
      release.target,
      JSON.stringify({ ...independent, databaseId: other }),
    );
    expect(() => release.run(other)).toThrow(
      "does not match the trusted target",
    );
    expect(
      database.prepare("SELECT completed FROM collection_name_backfill").get(),
    ).toEqual({ completed: 0 });
  });

  it("keeps the backfill pending and hides private details on a failed D1 write", () => {
    const release = standaloneBackfill();
    using database = release.database;
    database.exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON collection_name_backfill
      BEGIN SELECT RAISE(ABORT, 'private database error'); END;`);
    const failure = vi.fn(release.run);
    expect(failure).toThrow("D1 request failed");
    expect(String(failure.mock.results[0].value)).not.toContain(
      "private database error",
    );
    expect(
      database.prepare("SELECT completed FROM collection_name_backfill").get(),
    ).toEqual({ completed: 0 });
  });

  it("rejects an invalid release compatibility date before invoking cf", () => {
    const { config, run, capture } = independentRelease();
    const invalid = readFileSync(config, "utf8").replace(
      "2026-01-15",
      "2026-02-30",
    );
    writeFileSync(config, invalid);
    expect(() => run("deploy", "--tag", "v1.2.3", "--dry-run")).toThrow(
      "Incompatible Worker Build Output",
    );
    expect(existsSync(capture)).toBe(false);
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

  const creditsConfigurator = () => {
    const { target, run } = unpackIndependentRelease();
    return (creditsDescription: unknown) => {
      writeFileSync(
        target,
        JSON.stringify({ ...independent, creditsDescription }),
      );
      return run("configure").trim();
    };
  };

  it.each([
    ["é", '["é"]'],
    ['"', '["\\""]'],
    ["<>&\u2028\u2029", '["\\u003c\\u003e\\u0026\\u2028\\u2029"]'],
  ])(
    "accepts Credits with %j at the Worker variable limit and rejects one extra byte",
    (text, bindingJson) => {
      const configure = creditsConfigurator();
      const usedBytes = new TextEncoder().encode(bindingJson).byteLength;
      const paragraph = text + "a".repeat(maxWorkerVariableBytes - usedBytes);
      expect(() => configure([paragraph + "a"])).toThrow(
        "creditsDescription must fit within",
      );
      expect(configure([paragraph])).toBe(independent.databaseId);
    },
  );

  it("requires at least one nonblank paragraph for custom Credits", () => {
    const configure = creditsConfigurator();
    for (const invalid of ["one paragraph", [], ["First", "   "], [42]]) {
      expect(() => configure(invalid)).toThrow();
    }
    expect(configure(["First", "Second"])).toBe(independent.databaseId);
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
