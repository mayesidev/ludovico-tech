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

const directories: string[] = [];
const output = ".cloudflare/output/v1";
const worker = `${output}/workers/default`;
const script = resolve("scripts/release-bundle.sh");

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

  it("preserves additional Worker modules and assets when applying target configuration", () => {
    const { archive, bundle, destination, directory, manifest, sha } =
      scaffold();
    bundle("pack", archive);
    expect(() =>
      bundle("unpack", archive, destination, "f".repeat(40)),
    ).toThrow("does not match");
    expect(existsSync(destination)).toBe(false);
    bundle("unpack", archive, destination, sha);
    execFileSync(process.execPath, [
      "scripts/configure-release-worker.ts",
      destination,
      "staging",
    ]);
    const configured = readFileSync(
      join(destination, `${worker}/worker.config.json`),
      "utf8",
    );
    expect(JSON.parse(configured)).toMatchObject({
      name: "ludovico-tech-staging",
      manifest,
    });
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
