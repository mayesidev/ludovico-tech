import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { load } from "js-yaml";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { createCatalogDatabase } from "../../test/catalog-database";
import {
  deploymentWorkers,
  portableWorker,
} from "../../test/deployment-workers";
import { parseCollectionBackfillArguments } from "../catalog/backfill-collection-names";
import { classifyCiPaths } from "./ci-paths";

interface Step {
  uses?: string;
  run?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
  "continue-on-error"?: boolean | string;
}

interface Job extends Step {
  environment?: string;
  outputs?: Record<string, string>;
  steps?: Step[];
  needs?: string[];
  strategy?: { matrix?: { target?: string[] } };
}

const directory = ".github/workflows";
const workflow = (file: string) =>
  load(readFileSync(`${directory}/${file}`, "utf8")) as {
    jobs: Record<string, Job>;
  };

const evaluate = (
  expression: string,
  context: Record<string, unknown>,
  failed = false,
) => {
  const source = expression.trim().replace(/^\$\{\{|\}\}$/g, "");
  const functions = [
    { name: "always", value: true },
    { name: "failure", value: failed },
    { name: "cancelled", value: false },
    { name: "success", value: !failed },
  ].map(({ name, value }) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(value),
  }));
  const { tokens } = new Lexer(source).lex();
  const parsed = new Parser(tokens, Object.keys(context), functions).parse();
  return new Evaluator(
    parsed,
    JSON.parse(JSON.stringify(context), data.reviver) as data.Dictionary,
    new Map(functions.map((fn) => [fn.name, fn])),
  )
    .evaluate()
    .coerceString();
};

const enabled = (
  step: Step,
  context: Record<string, unknown>,
  failed = false,
) => evaluate(step.if ?? "success()", context, failed) === "true";

const runShell = (script: string, env: NodeJS.ProcessEnv, cwd?: string) => {
  const result = spawnSync("/bin/bash", ["-e", "-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "", ...env },
    timeout: 5000,
  });
  if (result.error) throw result.error;
  return result;
};

describe("workflow safety", () => {
  it("pins external actions and reusable workflows to full commit SHAs", () => {
    const files = readdirSync(directory).filter((file) =>
      /\.ya?ml$/.test(file),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      for (const job of Object.values(workflow(file).jobs)) {
        for (const { uses } of [job, ...(job.steps ?? [])]) {
          if (!uses || uses.startsWith("./")) continue;
          expect(uses).toMatch(/@[0-9a-f]{40}$/);
        }
      }
    }
  });

  it("blocks risky dependency changes before installing PR dependencies", () => {
    const { application } = workflow("ci.yml").jobs;
    const steps = application.steps ?? [];
    const review = steps.find((step) =>
      step.uses?.startsWith("actions/dependency-review-action@"),
    );
    if (!review) throw new Error("Missing dependency review");
    const github = { event_name: "pull_request" };
    expect(enabled(application, { github })).toBe(true);
    expect(enabled(review, { github })).toBe(true);
    expect(steps.indexOf(review)).toBeLessThan(
      steps.findIndex((step) => /\bpnpm install\b/.test(step.run ?? "")),
    );
    expect(review["continue-on-error"]).toBeFalsy();
    expect(review.with?.["warn-only"]).toBeFalsy();
    expect(review.with?.["fail-on-severity"]).toBe("high");
    expect(
      String(review.with?.["fail-on-scopes"]).split(/,\s*/).sort(),
    ).toEqual(["development", "runtime", "unknown"]);
  });

  it.each([
    ["push", ["README.md"], true],
    ["push", ["renovate.json"], true],
    ["pull_request", ["README.md"], false],
    ["pull_request", ["renovate.json"], false],
    ["pull_request", ["src/client/App.tsx"], true],
  ] as const)(
    "verification for %s changing %j includes application and browser checks: %s",
    (event_name, files, required) => {
      const { paths, application, browser } = workflow("ci.yml").jobs;
      const github = { event_name };
      const steps = {
        changes: { outputs: { full: String(classifyCiPaths(files).full) } },
      };
      const full = evaluate(paths.outputs!.full, { github, steps });
      const needs = { paths: { outputs: { full } } };
      const context = { github, needs };
      expect(enabled(browser, context)).toBe(required);
      for (const command of [
        "pnpm lint",
        "pnpm typecheck",
        "pnpm test:coverage",
        "pnpm audit:production",
        "pnpm build",
      ]) {
        const step = application.steps?.find(({ run }) =>
          run?.split("\n").includes(command),
        );
        if (!step) throw new Error(`Missing CI step for ${command}`);
        expect(enabled(step, context)).toBe(required);
      }
    },
  );

  it.each([
    ["pull_request", [".node-version", "package.json"], true],
    ["pull_request", [".node-version"], true],
    ["pull_request", ["package.json", "pnpm-lock.yaml"], false],
    ["pull_request", ["src/client/App.tsx"], false],
    ["pull_request", ["README.md"], false],
    ["push", [".node-version"], false],
  ] as const)(
    "%s changing %j runs the CI runtime scan: %s",
    (event, files, scan) => {
      const { paths, runtime } = workflow("ci.yml").jobs;
      const scope = classifyCiPaths(files);
      const steps = {
        changes: { outputs: { node_runtime: String(scope.nodeRuntime) } },
      };
      const github = { event_name: event };
      const node_runtime = evaluate(paths.outputs?.node_runtime ?? "''", {
        github,
        steps,
      });
      expect(node_runtime).toBe(String(scan));
      const needs = { paths: { outputs: { node_runtime } } };
      expect(enabled(runtime, { github, needs })).toBe(scan);
    },
  );

  it.each([
    [{}, 0],
    [{ full: "false", browser: "skipped" }, 0],
    [{ paths: "failure" }, 1],
    [{ application: "failure" }, 1],
    [{ browser: "failure" }, 1],
    [{ browser: "skipped" }, 1],
    [{ full: "false", browser: "failure" }, 1],
    [{ full: "" }, 1],
    [{ scan: "true", runtime: "success" }, 0],
    [{ scan: "true", runtime: "failure" }, 1],
    [{ scan: "true", runtime: "skipped" }, 1],
    [{ scan: "true", runtime: "cancelled" }, 1],
    [{ scan: "" }, 1],
  ] as const)("CI verification with %j exits %i", (overrides, status) => {
    const { full, paths, application, browser, scan, runtime } = {
      full: "true",
      paths: "success",
      application: "success",
      browser: "success",
      scan: "false",
      runtime: "skipped",
      ...overrides,
    };
    const { verify, browser: browserJob } = workflow("ci.yml").jobs;
    const gate = verify.steps?.find((step) => step.env?.FULL_VERIFICATION);
    if (!gate?.run) throw new Error("Missing CI verification gate");
    const results = {
      paths: { result: paths, outputs: { full, node_runtime: scan } },
      application: { result: application },
      browser: { result: browser },
      runtime: { result: runtime },
    };
    const needs = Object.fromEntries(
      Object.entries(results).filter(([job]) => verify.needs?.includes(job)),
    );
    expect(enabled(browserJob, { needs })).toBe(full === "true");
    expect(
      enabled(
        verify,
        { needs },
        [paths, application, browser, runtime].includes("failure"),
      ),
    ).toBe(true);
    const env = Object.fromEntries(
      Object.entries(gate.env ?? {}).map(([name, expression]) => [
        name,
        evaluate(expression, { needs }),
      ]),
    );
    expect(runShell(gate.run, env).status).toBe(status);
  });

  it.each([
    ["push", "success", true],
    ["pull_request", "success", false],
    ["push", "failure", false],
    ["push", "cancelled", false],
  ] as const)(
    "release after %s CI with conclusion %s: %s",
    (event, conclusion, publish) => {
      const { release } = workflow("release.yml").jobs;
      const repository = "owner/project";
      const github = {
        repository,
        event: {
          workflow_run: {
            event,
            conclusion,
            head_repository: { full_name: repository },
          },
        },
      };
      expect(enabled(release, { github })).toBe(publish);
      github.event.workflow_run.head_repository.full_name = "fork/project";
      expect(enabled(release, { github })).toBe(false);
    },
  );

  it.each([
    ["pull_request", "refs/pull/1/merge", "success", false],
    ["push", "refs/heads/main", "failure", false],
    ["push", "refs/heads/main", "skipped", false],
    ["push", "refs/heads/other", "success", false],
    ["push", "refs/heads/main", "success", true],
  ] as const)(
    "signing a %s on %s with verification %s: %s",
    (event, ref, result, allowed) => {
      const { attest } = workflow("ci.yml").jobs;
      const github = { event_name: event, ref };
      const needs = { application: { result: "success" }, verify: { result } };
      expect(enabled(attest, { github, needs }, result === "failure")).toBe(
        allowed,
      );
    },
  );
});

describe("security audits", () => {
  const { dependencies, runtime } = workflow("security.yml").jobs;
  const runtimeSteps = workflow("node-runtime.yml").jobs.runtime.steps ?? [];
  const deployed = workflow("deployment-audit.yml").jobs[
    "deployed-dependencies"
  ];
  const github = {
    repository: "mayesidev/ludovico-tech",
    ref: "refs/heads/main",
    event_name: "schedule",
  };

  it("keeps repository scans available in forks without probing upstream sites", () => {
    const fork = { github: { ...github, repository: "another/ludovico-tech" } };
    expect(enabled(dependencies, fork)).toBe(true);
    expect(enabled(runtime, fork)).toBe(true);
    expect(enabled(deployed, fork)).toBe(false);
    expect(enabled(deployed, { github })).toBe(true);
    expect(
      enabled(deployed, { github: { ...github, ref: "refs/heads/topic" } }),
    ).toBe(false);
    expect([...(deployed.strategy?.matrix?.target ?? [])].sort()).toEqual([
      "production",
      "production-family-bonding",
    ]);
  });

  it.each([
    ["main", 0],
    ["main", 42],
    ["production", 0],
    ["production", 42],
    ["production-family-bonding", 42],
  ] as const)(
    "audits the %s lockfile and propagates exit code %i",
    (target, status) => {
      const job = target === "main" ? dependencies : deployed;
      const audit = job.steps?.find((step) =>
        /\bpnpm\s+audit\b/.test(step.run ?? ""),
      );
      if (!audit?.run) throw new Error("Missing dependency audit");
      const context = { github, matrix: { target } };
      expect(enabled(audit, context)).toBe(true);
      expect(audit["continue-on-error"]).toBeFalsy();
      expect(job["continue-on-error"]).toBeFalsy();
      using workspace = mkdtempDisposableSync(join(tmpdir(), "audit-"));
      const auditedLockfile = join(workspace.path, "audited-lockfile");
      const summary = join(workspace.path, "summary");
      const releaseSha = "a".repeat(40);
      writeFileSync(summary, "");
      writeFileSync(join(workspace.path, "pnpm-lock.yaml"), "main");
      const result = runShell(
        `
          node() {
            [[ "$1" == scripts/deploy/deployed-revision.ts && "$2" == "$EXPECTED_TARGET" ]] || return 2
            echo "$RELEASE_SHA"
          }
          git() {
            [[ "$1" == show && "$2" == "$RELEASE_SHA:pnpm-lock.yaml" ]] || return 3
            echo released
          }
          pnpm() {
            cp pnpm-lock.yaml "$AUDITED_LOCKFILE"
            return "$AUDIT_STATUS"
          }
          ${audit.run}`,
        {
          PATH: "/usr/bin:/bin",
          AUDITED_LOCKFILE: auditedLockfile,
          AUDIT_STATUS: String(status),
          EXPECTED_TARGET: target,
          RELEASE_SHA: releaseSha,
          RUNNER_TEMP: workspace.path,
          GITHUB_WORKSPACE: workspace.path,
          GITHUB_STEP_SUMMARY: summary,
          TARGET: audit.env?.TARGET ? evaluate(audit.env.TARGET, context) : "",
        },
        workspace.path,
      );
      expect(result.status).toBe(status);
      expect(
        result.stdout + result.stderr + readFileSync(summary, "utf8"),
      ).not.toContain(releaseSha);
      expect(readFileSync(auditedLockfile, "utf8").trim()).toBe(
        target === "main" ? "main" : "released",
      );
    },
  );

  it.each([
    ["pull_request", "refs/pull/42/merge", true, false],
    ["schedule", "refs/heads/main", false, true],
    ["push", "refs/heads/main", false, true],
  ] as const)(
    "%s on %s: block Node findings=%s, publish=%s",
    (event, ref, block, publish) => {
      const context = { github: { ...github, event_name: event, ref } };
      const scan = runtimeSteps.find((step) =>
        step.uses?.startsWith("anchore/scan-action@"),
      );
      const upload = runtimeSteps.find((step) =>
        step.uses?.startsWith("github/codeql-action/upload-sarif@"),
      );
      if (!scan || !upload) throw new Error("Missing runtime scan or upload");
      expect(enabled(scan, context)).toBe(true);
      expect(scan["continue-on-error"]).toBeFalsy();
      expect(evaluate(String(scan.with?.["fail-build"]), context)).toBe(
        String(block),
      );
      expect(scan.with?.["severity-cutoff"]).toBe("high");
      expect(enabled(upload, context)).toBe(publish);
    },
  );

  it.each([
    ["matching binary", "26.14.0", "26.14.0", 0],
    ["wrong version", "26.13.0", "26.14.0", 1],
    ["wrong CPE", "26.14.0", "26.13.0", 1],
    ["empty inventory", null, null, 1],
  ] as const)("Node inventory: %s", (_, version, cpeVersion, status) => {
    const steps = runtimeSteps;
    const inventory = steps.find((step) =>
      step.uses?.startsWith("anchore/sbom-action@"),
    );
    const scan = steps.find((step) =>
      step.uses?.startsWith("anchore/scan-action@"),
    );
    const output = inventory?.with?.["output-file"];
    if (!inventory || !scan || typeof output !== "string")
      throw new Error("Missing inventory or scan");
    expect(scan.with?.sbom).toBe(output);
    const gate = steps
      .slice(steps.indexOf(inventory) + 1, steps.indexOf(scan))
      .find((step) => step.run);
    if (!gate?.run) throw new Error("Missing inventory gate before scan");
    expect(enabled(gate, { github })).toBe(true);
    expect(gate["continue-on-error"]).toBeFalsy();
    expect(enabled(scan, { github })).toBe(true);
    expect(enabled(scan, { github }, true)).toBe(false);
    using workspace = mkdtempDisposableSync(join(tmpdir(), "inventory-"));
    writeFileSync(join(workspace.path, ".node-version"), "26.14.0\n");
    const binary = {
      name: "node",
      type: "binary",
      version,
      cpes: [{ cpe: `cpe:2.3:a:nodejs:node.js:${cpeVersion}:*:*:*:*:*:*:*` }],
    };
    writeFileSync(
      join(workspace.path, output),
      JSON.stringify({ artifacts: version ? [binary] : [] }),
    );
    const result = runShell(
      gate.run,
      { PATH: process.env.PATH ?? "" },
      workspace.path,
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(status);
  });
});

describe("staging release selection", () => {
  const { resolve, deploy } = workflow("deploy-staging.yml").jobs;
  const step = resolve.steps?.find(({ id }) => id === "release");
  const published = (tag_name: string) => ({
    tag_name,
    draft: false,
    prerelease: false,
  });

  it("keeps staging on the newer release after recovery but allows an explicit older tag", () => {
    if (!step?.run) throw new Error("Missing staging release resolver");
    using workspace = mkdtempDisposableSync(join(tmpdir(), "staging-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: workspace.path,
        encoding: "utf8",
      }).trim();
    git("init", "--quiet", "--object-format=sha1");
    const taggedCommit = (tag: string) => {
      git(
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
        tag,
      );
      git("tag", tag);
      return git("rev-parse", "HEAD");
    };
    const older = published("v1.0.9");
    const newer = published("v1.0.10");
    const oldSha = taggedCommit(older.tag_name);
    const newSha = taggedCommit(newer.tag_name);
    const output = join(workspace.path, "output");
    const firstPage = [
      { ...published("v2.0.0"), draft: true },
      { ...published("v3.0.0"), prerelease: true },
      published("v4.0.0-beta.1"),
    ];

    const select = (sha: string, manual = false) => {
      const event_name = manual ? "workflow_dispatch" : "workflow_run";
      const github = {
        event_name,
        event: manual
          ? {}
          : {
              workflow_run: {
                head_sha: sha,
                event: "workflow_run",
                conclusion: "success",
              },
            },
      };
      const inputs = manual ? { tag: older.tag_name } : {};
      const vars = { STAGING_DEPLOY_ENABLED: "true" };
      expect(enabled(resolve, { github, vars })).toBe(true);
      writeFileSync(output, "");
      const result = runShell(
        `
        gh() {
          case "$*" in
            "api repos/owner/app/releases/tags/${older.tag_name}") echo "$OLDER" ;;
            "api repos/owner/app/releases/tags/${newer.tag_name}") echo "$NEWER" ;;
            "api --paginate repos/owner/app/releases?"*) printf '%s\\n' "$FIRST_PAGE" "$SECOND_PAGE" ;;
            *) return 2 ;;
          esac
        }
        ${step.run}`,
        {
          PATH: process.env.PATH,
          GIT_DIR: join(workspace.path, ".git"),
          GITHUB_EVENT_NAME: event_name,
          GITHUB_REPOSITORY: "owner/app",
          GITHUB_OUTPUT: output,
          REQUESTED_TAG: evaluate(step.env!.REQUESTED_TAG, { inputs }),
          TRIGGER_SHA: evaluate(step.env!.TRIGGER_SHA, { github }),
          OLDER: JSON.stringify(older),
          NEWER: JSON.stringify(newer),
          FIRST_PAGE: JSON.stringify(firstPage),
          SECOND_PAGE: JSON.stringify([newer]),
        },
      );
      expect(result.status).toBe(0);
      const steps = {
        release: { outputs: parseEnv(readFileSync(output, "utf8")) },
      };
      const outputs = Object.fromEntries(
        Object.entries(resolve.outputs!).map(([key, value]) => [
          key,
          evaluate(value, { steps }),
        ]),
      );
      return enabled(deploy, { needs: { resolve: { outputs } } })
        ? outputs
        : null;
    };

    expect(select(newSha)).toMatchObject({ tag: newer.tag_name, sha: newSha });
    // The recovered release appears first by publication time.
    firstPage.unshift(older);
    expect(select(oldSha)).toBeNull();
    expect(select(newSha)).toMatchObject({ tag: newer.tag_name, sha: newSha });
    expect(select(oldSha, true)).toMatchObject({
      tag: older.tag_name,
      sha: oldSha,
    });
  });
});

describe.each([
  ["deploy-staging.yml", "staging"],
  ["deploy.yml", "production"],
  ["deploy-production-family-bonding.yml", "production-family-bonding"],
] as const)("%s cutover safety", (file, target) => {
  const { deploy } = workflow(file).jobs;
  const steps = deploy.steps ?? [];
  const worker = deploymentWorkers[target];
  const modes =
    target === "production-family-bonding"
      ? ["prepare", "activate", "deploy"]
      : [undefined];
  const requiredStep = (command: RegExp, occurrence = 0) => {
    const step = steps.filter(
      (step): step is Step & { run: string } =>
        typeof step.run === "string" && command.test(step.run),
    )[occurrence];
    if (!step) throw new Error(`Missing deployment gate: ${command.source}`);
    expect(step["continue-on-error"]).toBeFalsy();
    return step;
  };

  const failedCommandArgs = (
    step: Step,
    command: "node" | "node_modules/.bin/cf" | "pnpm",
    env: NodeJS.ProcessEnv = {},
  ) => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "workflow-"));
    const result = runShell(
      `function ${command} { printf '%s\\0' "$@"; return 42; }\n${step.run}`,
      env,
      workspace.path,
    );
    expect(result.status).toBe(42);
    return result.stdout.split("\0").slice(0, -1);
  };

  const deployCommand = /managed-worker\.ts deploy\b/;
  const migrationCommand = /\bd1\s+migrations\s+apply\b/;
  const expectDeployment = (step: Step, maintenance: boolean) => {
    expect(failedCommandArgs(step, "node", { RUNNER_TEMP: "/runner" })).toEqual(
      [
        "scripts/deploy/managed-worker.ts",
        "deploy",
        target,
        "--secrets-file",
        `/runner/${target}-secrets.json`,
        ...(maintenance ? ["--maintenance"] : []),
      ],
    );
  };

  const configure = (directory: string) => {
    const output = join(directory, ".cloudflare/output/v1/workers/default");
    mkdirSync(output, { recursive: true });
    const config = join(output, "worker.config.json");
    writeFileSync(config, JSON.stringify(portableWorker()));
    const selection = requiredStep(/managed-worker\.ts configure/);
    const envFile = join(directory, "github-env");
    const selected = runShell(selection.run, {
      PATH: process.env.PATH ?? "",
      RELEASE_DIR: directory,
      GITHUB_ENV: envFile,
    });
    expect(selected.status).toBe(0);
    const env: NodeJS.ProcessEnv = {
      ...parseEnv(readFileSync(envFile, "utf8")),
      RELEASE_DIR: directory,
    };
    return { config, env };
  };

  it("uses the configured package's database and migrations throughout cutover", () => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "deploy-"));
    const { config, env } = configure(workspace.path);
    expect(env.DEPLOYMENT_DATABASE_ID).toBe(worker.databaseId);
    expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
      compatibilityDate: "2026-01-15",
      name: worker.name,
      domains: [worker.domain],
      env: {
        DB: { id: worker.databaseId, name: worker.name },
        AUTH_MODE: { value: "google" },
        APP_ENV: { value: target === "staging" ? "staging" : "production" },
      },
      triggers: [{ type: "scheduled", schedule: "*/15 * * * *" }],
    });
    const migrations = join(workspace.path, "migrations");

    const preflight = requiredStep(/\bcheck-migration-compatibility\b/);
    for (const mode of modes) {
      const args = failedCommandArgs(preflight, "node", {
        ...env,
        DEPLOYMENT_MODE: evaluate(preflight.env?.DEPLOYMENT_MODE ?? "''", {
          inputs: { mode },
        }),
      });
      expect(args).toEqual([
        "scripts/deploy/release-gates.ts",
        "check-migration-compatibility",
        migrations,
        target,
        worker.databaseId,
        ...(mode ? [mode] : []),
      ]);
    }

    const migrate = requiredStep(migrationCommand);
    expect(failedCommandArgs(migrate, "node_modules/.bin/cf", env)).toEqual([
      "d1",
      "migrations",
      "apply",
      worker.databaseId,
      "--dir",
      migrations,
    ]);
    const checked = requiredStep(/\bcheck-migrations\b/);
    expect(
      failedCommandArgs(
        {
          ...checked,
          run: `function node_modules/.bin/cf { printf '%s\\0' "$@" >> "$RUNNER_TEMP/ledger-query"; }\n${checked.run}`,
        },
        "node",
        { ...env, RUNNER_TEMP: workspace.path },
      ),
    ).toEqual([
      "scripts/deploy/release-gates.ts",
      "check-migrations",
      migrations,
      join(workspace.path, "applied-migrations.json"),
    ]);
    const query = readFileSync(join(workspace.path, "ledger-query"), "utf8")
      .split("\0")
      .slice(0, -1);
    expect(query).toEqual([
      "d1",
      "query",
      worker.databaseId,
      "--sql",
      expect.any(String),
    ]);
    using database = createCatalogDatabase();
    expect(database.prepare(query[4]).all()).toEqual(
      readdirSync("migrations")
        .filter((name) => name.endsWith(".sql"))
        .sort()
        .map((name) => ({ name })),
    );
  });

  it("rejects a swapped database in the private deployment copy", () => {
    using workspace = mkdtempDisposableSync(join(tmpdir(), "deploy-"));
    const other = target === "production" ? "staging" : "production";
    const release = join(workspace.path, "package");
    const { config, env } = configure(release);
    const configured = readFileSync(config, "utf8");
    writeFileSync(
      config,
      configured.replace(
        worker.databaseId,
        deploymentWorkers[other].databaseId,
      ),
    );
    writeFileSync(join(release, "commit"), "a".repeat(40));
    const result = runShell(
      'node "$SCRIPT" deploy "$TARGET" --dry-run',
      {
        ...env,
        PATH: process.env.PATH ?? "",
        SCRIPT: join(process.cwd(), "scripts/deploy/managed-worker.ts"),
        TARGET: target,
        RELEASE_DIR: release,
        RELEASE_TAG: "v1.0.0",
        RELEASE_SHA: "a".repeat(40),
      },
      workspace.path,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Worker build does not identify the target D1 database",
    );
  });

  it("requires verified maintenance before migration and backfill before activation", () => {
    expect(deploy.environment).toBe(target);
    const download = requiredStep(/release-bundle\.sh download/);
    const audit = requiredStep(/production-audit\.ts/);
    const selection = requiredStep(/managed-worker\.ts configure/);
    const preflight = requiredStep(/\bcheck-migration-compatibility\b/);
    const maintenance = requiredStep(deployCommand);
    const verified = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+maintenance\b/,
    );
    const migrate = requiredStep(migrationCommand);
    const checked = requiredStep(/\bcheck-migrations\b/);
    const backfill = requiredStep(/\bbackfill:collection-names\b/);
    const activate = requiredStep(deployCommand, 1);
    const healthy = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+active\b/,
    );
    const mandatory = [
      download,
      audit,
      selection,
      preflight,
      maintenance,
      verified,
      ...(target === "staging" ? [] : [requiredStep(/\bget-bookmark\b/)]),
      migrate,
      checked,
      backfill,
    ];
    const gates = [...mandatory, activate, healthy];
    for (const [index, gate] of gates.slice(1).entries()) {
      expect(steps.indexOf(gate)).toBeGreaterThan(steps.indexOf(gates[index]));
    }
    expectDeployment(maintenance, true);
    expectDeployment(activate, false);
    for (const mode of modes) {
      const context = { inputs: { mode } };
      for (const gate of mandatory) {
        expect(enabled(gate, context)).toBe(
          gate !== migrate || mode !== "activate",
        );
      }
      expect(enabled(activate, context)).toBe(mode !== "prepare");
      expect(enabled(healthy, context)).toBe(mode !== "prepare");
    }
  });

  it("checks for an idle refresh before migrating an existing catalog", () => {
    const idle = requiredStep(/\bcheck-refresh-idle\b/);
    const migrate = requiredStep(migrationCommand);
    for (const mode of modes) {
      expect(enabled(idle, { inputs: { mode } })).toBe(
        mode === undefined || mode === "deploy",
      );
    }
    expect(steps.indexOf(idle)).toBeLessThan(steps.indexOf(migrate));
  });

  if (target === "production-family-bonding") {
    it("disables refresh only on an idle schedule during preparation", () => {
      const disable = requiredStep(/UPDATE tmdb_refresh_schedule/);
      for (const mode of modes) {
        expect(enabled(disable, { inputs: { mode } })).toBe(mode === "prepare");
      }
      const args = failedCommandArgs(disable, "node_modules/.bin/cf", {
        DEPLOYMENT_DATABASE_ID: worker.databaseId,
      });
      expect(args).toEqual([
        "d1",
        "query",
        worker.databaseId,
        "--sql",
        expect.any(String),
      ]);
      using database = createCatalogDatabase();
      const lease = database.prepare(
        "UPDATE tmdb_refresh_schedule SET enabled = 1, lease_expires_at = ? WHERE id = 1",
      );
      const schedule = database.prepare(
        "SELECT enabled, lease_expires_at FROM tmdb_refresh_schedule WHERE id = 1",
      );
      for (const expiry of ["2099-01-01T00:00:00Z", null]) {
        lease.run(expiry);
        database.exec(args[4]);
        expect(schedule.get()).toEqual({
          enabled: expiry ? 1 : 0,
          lease_expires_at: expiry,
        });
      }
    });

    it.each([
      ["prepare", /\bcheck-production-family-bonding-empty\b/],
      ["activate", /\bcheck-production-family-bonding-initial\b/],
      ["deploy", /\bcheck-production-family-bonding-populated\b/],
    ] as const)(
      "runs the %s catalog gate only in that mode",
      (expectedMode, check) => {
        const gate = requiredStep(check);
        for (const mode of modes) {
          expect(enabled(gate, { inputs: { mode } })).toBe(
            mode === expectedMode,
          );
        }
        expect(steps.indexOf(gate)).toBeLessThan(
          steps.indexOf(requiredStep(deployCommand, 1)),
        );
      },
    );

    it("requires refresh to remain disabled only during initial setup", () => {
      const disabled = requiredStep(/\bcheck-refresh-disabled\b/);
      for (const mode of modes) {
        expect(enabled(disabled, { inputs: { mode } })).toBe(mode !== "deploy");
      }
    });
  }

  it("propagates a failed backfill against the intended database", () => {
    const backfill = requiredStep(/\bbackfill:collection-names\b/);
    const [command, ...args] = failedCommandArgs(backfill, "pnpm", {
      RELEASE_DIR: process.cwd(),
    });
    expect(command).toBe("backfill:collection-names");
    expect(parseCollectionBackfillArguments(args).environment).toBe(target);
  });

  it("restores and verifies maintenance on failure after entering maintenance", () => {
    const maintenance = requiredStep(deployCommand);
    const health = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+active\b/,
    );
    const recovery = steps
      .slice(steps.indexOf(health) + 1)
      .filter(
        (step) =>
          step.run &&
          (deployCommand.test(step.run) ||
            /verify-cloudflare-deployment\.ts"?\s+maintenance\b/.test(
              step.run,
            )),
      );
    if (!maintenance.id) throw new Error("Missing maintenance outcome");
    expect(recovery).toHaveLength(2);
    expectDeployment(recovery[0], true);
    expect(recovery[1].run).toMatch(
      /verify-cloudflare-deployment\.ts"?\s+maintenance\b/,
    );
    const afterMaintenance = {
      steps: { [maintenance.id]: { outcome: "success" } },
    };
    const beforeMaintenance = {
      steps: { [maintenance.id]: { outcome: "skipped" } },
    };
    for (const step of recovery) {
      expect(step["continue-on-error"]).toBeFalsy();
      expect(enabled(step, afterMaintenance, true)).toBe(true);
      expect(enabled(step, beforeMaintenance, true)).toBe(false);
      expect(enabled(step, afterMaintenance)).toBe(false);
    }
  });
});
