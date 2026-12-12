import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { load } from "js-yaml";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCollectionBackfillArguments } from "./backfill-collection-names";

interface Step {
  uses?: string;
  run?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean | string;
}

interface Job extends Step {
  environment?: string;
  steps?: Step[];
  needs?: string[];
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

const runShell = (script: string, env: Record<string, string>) => {
  const result = spawnSync("/bin/bash", ["-e", "-c", script], {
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

  it.each([
    ["true", "success", "success", "success", 0],
    ["false", "success", "success", "skipped", 0],
    ["true", "failure", "success", "success", 1],
    ["false", "success", "failure", "skipped", 1],
    ["true", "success", "success", "failure", 1],
    ["true", "success", "success", "skipped", 1],
    ["false", "success", "success", "failure", 1],
    ["", "success", "success", "success", 1],
  ] as const)(
    "CI full=%s, paths=%s, app=%s, browser=%s exits %i",
    (full, paths, application, browser, status) => {
      const { verify, browser: browserJob } = workflow("ci.yml").jobs;
      const gate = verify.steps?.find((step) => step.env?.FULL_VERIFICATION);
      if (!gate?.run) throw new Error("Missing CI verification gate");
      const results = {
        paths: { result: paths, outputs: { full } },
        application: { result: application },
        browser: { result: browser },
      };
      const needs = Object.fromEntries(
        Object.entries(results).filter(([job]) => verify.needs?.includes(job)),
      );
      expect(enabled(browserJob, { needs })).toBe(full === "true");
      expect(
        enabled(
          verify,
          { needs },
          [paths, application, browser].includes("failure"),
        ),
      ).toBe(true);
      const env = Object.fromEntries(
        Object.entries(gate.env ?? {}).map(([name, expression]) => [
          name,
          evaluate(expression, { needs }),
        ]),
      );
      expect(runShell(gate.run, env).status).toBe(status);
    },
  );

  it.each([
    ["push", "success", true],
    ["pull_request", "success", false],
    ["push", "failure", false],
    ["push", "cancelled", false],
  ] as const)(
    "release after %s CI with conclusion %s: %s",
    (event, conclusion, publish) => {
      const { release } = workflow("release.yml").jobs;
      const github = { event: { workflow_run: { event, conclusion } } };
      expect(enabled(release, { github })).toBe(publish);
    },
  );
});

describe.each([
  ["deploy-staging.yml", "staging"],
  ["deploy.yml", "production"],
  ["deploy-production-family-bonding.yml", "production-family-bonding"],
])("%s cutover safety", (file, target) => {
  const { deploy } = workflow(file).jobs;
  const steps = deploy.steps ?? [];
  const requiredStep = (command: RegExp) => {
    const step = steps.find(({ run }) => run && command.test(run));
    if (!step?.run)
      throw new Error(`Missing deployment gate: ${command.source}`);
    expect(step["continue-on-error"]).toBeFalsy();
    return step;
  };

  it("requires verified maintenance before migration and backfill before activation", () => {
    expect(deploy.environment).toBe(target);
    const preflight = requiredStep(/\bcheck-migration-compatibility\b/);
    const maintenance = requiredStep(/\bwrangler deploy\b/);
    const verified = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+maintenance\b/,
    );
    const migrate = requiredStep(/\bd1 migrations apply\b/);
    const checked = requiredStep(/\bcheck-migrations\b/);
    const backfill = requiredStep(/\bbackfill:collection-names\b/);
    const activate = requiredStep(/MAINTENANCE_MODE:false/);
    const healthy = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+active\b/,
    );
    const mandatory = [
      preflight,
      maintenance,
      verified,
      migrate,
      checked,
      backfill,
    ];
    const gates = [...mandatory, activate, healthy];
    for (const [index, gate] of gates.slice(1).entries()) {
      expect(steps.indexOf(gate)).toBeGreaterThan(steps.indexOf(gates[index]));
    }
    expect(maintenance.run).toContain("MAINTENANCE_MODE:true");
    expect(migrate.run).toMatch(new RegExp(`--env\\s+${target}(?:\\s|$)`));
    const modes =
      target === "production-family-bonding"
        ? ["prepare", "activate", "deploy"]
        : [undefined];
    for (const mode of modes) {
      const context = { inputs: { mode } };
      for (const gate of mandatory) expect(enabled(gate, context)).toBe(true);
      expect(enabled(activate, context)).toBe(mode !== "prepare");
      expect(enabled(healthy, context)).toBe(mode !== "prepare");
    }
  });

  it("checks for an idle refresh before migrating an existing catalog", () => {
    const idle = requiredStep(/\bcheck-refresh-idle\b/);
    const migrate = requiredStep(/\bd1 migrations apply\b/);
    expect(enabled(idle, { inputs: { mode: "deploy" } })).toBe(true);
    expect(steps.indexOf(idle)).toBeLessThan(steps.indexOf(migrate));
  });

  if (target === "production-family-bonding") {
    it.each([
      ["prepare", /\bcheck-production-family-bonding-empty\b/],
      ["activate", /\bcheck-production-family-bonding-initial\b/],
      ["deploy", /\bcheck-production-family-bonding-populated\b/],
    ] as const)(
      "requires the appropriate catalog state for %s",
      (mode, check) => {
        const gate = requiredStep(check);
        const context = { inputs: { mode } };
        expect(enabled(gate, context)).toBe(true);
        expect(steps.indexOf(gate)).toBeLessThan(
          steps.indexOf(requiredStep(/MAINTENANCE_MODE:false/)),
        );
        expect(
          enabled(requiredStep(/\bcheck-refresh-disabled\b/), context),
        ).toBe(mode !== "deploy");
      },
    );
  }

  it("propagates a failed backfill against the intended database", () => {
    const backfill = requiredStep(/\bbackfill:collection-names\b/);
    const result = runShell(
      `pnpm() { printf '%s\\n' "$@"; return 42; }\n${backfill.run}`,
      {},
    );
    const [command, ...args] = result.stdout.trim().split("\n");
    expect(command).toBe("backfill:collection-names");
    expect(parseCollectionBackfillArguments(args).environment).toBe(target);
    expect(result.status).toBe(42);
  });

  it("restores and verifies maintenance on failure after entering maintenance", () => {
    const maintenance = requiredStep(/\bwrangler deploy\b/);
    const health = requiredStep(
      /verify-cloudflare-deployment\.ts"?\s+active\b/,
    );
    const recovery = steps
      .slice(steps.indexOf(health) + 1)
      .filter(
        (step) =>
          step.run &&
          /MAINTENANCE_MODE:true|verify-cloudflare-deployment\.ts"?\s+maintenance\b/.test(
            step.run,
          ),
      );
    if (!maintenance.id) throw new Error("Missing maintenance outcome");
    expect(recovery).toHaveLength(2);
    expect(recovery[0].run).toContain("MAINTENANCE_MODE:true");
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
      expect(enabled(step, afterMaintenance, true)).toBe(true);
      expect(enabled(step, beforeMaintenance, true)).toBe(false);
      expect(enabled(step, afterMaintenance)).toBe(false);
    }
  });
});
