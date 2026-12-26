import type { WorkerConfig } from "cf/config";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { isCreditsDescription } from "../../src/shared/credits.ts";
import {
  defaultWorkerName,
  hostedAuthMode,
  refreshSchedule,
} from "./worker-defaults.ts";

// Verified Cloudflare's 5 KB limit by uploading undeployed Worker versions.
// One byte over the limit returns error 10054.
// https://developers.cloudflare.com/workers/platform/limits/#environment-variables
export const maxWorkerVariableBytes = 5_120;
const output = ".cloudflare/output/v1";
export const configFile = `${output}/workers/default/worker.config.json`;
export const databaseIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workerNamePattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const databaseNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const hostnamePattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function workerSettings(target: unknown) {
  const fields = [
    "worker",
    "domain",
    "databaseName",
    "databaseId",
    "environment",
    "creditsDescription",
  ];
  if (
    !target ||
    typeof target !== "object" ||
    Object.keys(target).some((key) => !fields.includes(key))
  )
    throw new Error(
      "Expected worker, domain, databaseName, databaseId, environment and optional creditsDescription",
    );
  const {
    worker,
    domain,
    databaseName,
    databaseId,
    environment,
    creditsDescription,
  } = target as Record<string, unknown>;
  if (
    typeof worker !== "string" ||
    !workerNamePattern.test(worker) ||
    typeof domain !== "string" ||
    domain.length > 253 ||
    !hostnamePattern.test(domain) ||
    typeof databaseName !== "string" ||
    !databaseNamePattern.test(databaseName) ||
    typeof databaseId !== "string" ||
    !databaseIdPattern.test(databaseId) ||
    (environment !== "staging" && environment !== "production")
  )
    throw new Error(
      "Invalid Worker, domain, D1 identity or hosted environment",
    );

  if (creditsDescription !== undefined) {
    if (!isCreditsDescription(creditsDescription)) {
      throw new Error(
        "creditsDescription must be a nonempty array of nonblank paragraphs",
      );
    }
    // Match the Unicode escapes Cloudflare counts when sizing a JSON binding.
    const bindingJson = JSON.stringify(creditsDescription)
      .replaceAll("&", "\\u0026")
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("\u2028", "\\u2028")
      .replaceAll("\u2029", "\\u2029");
    if (
      new TextEncoder().encode(bindingJson).byteLength > maxWorkerVariableBytes
    ) {
      throw new Error(
        `creditsDescription must fit within ${maxWorkerVariableBytes} UTF-8 bytes as a Cloudflare JSON binding`,
      );
    }
  }

  return {
    name: worker,
    domains: [domain],
    triggers: [{ type: "scheduled", schedule: refreshSchedule }],
    env: {
      ASSETS: { type: "assets" },
      CF_VERSION_METADATA: { type: "version-metadata" },
      DB: { type: "d1", name: databaseName, id: databaseId },
      APP_ENV: { type: "text", value: environment },
      AUTH_MODE: { type: "text", value: hostedAuthMode },
      ...(creditsDescription && {
        CREDITS_DESCRIPTION: { type: "json", value: creditsDescription },
      }),
      TMDB_READ_ACCESS_TOKEN: { type: "secret" },
      GOOGLE_CLIENT_ID: { type: "secret" },
      GOOGLE_CLIENT_SECRET: { type: "secret" },
      GOOGLE_REDIRECT_URI: { type: "secret" },
      ALLOWED_EMAILS: { type: "secret" },
    },
  } satisfies Pick<WorkerConfig, "name" | "domains" | "triggers" | "env">;
}

type Settings = ReturnType<typeof workerSettings>;

export function validateWorker(
  worker: WorkerConfig,
  expectedName: string,
): void {
  if (worker.name !== expectedName) {
    throw new Error(`Worker name must be ${expectedName}`);
  }
  if (worker.workersDev !== false) {
    throw new Error(`${expectedName} workers.dev exposure must be disabled`);
  }
  if (worker.previewUrls !== false) {
    throw new Error(`${expectedName} preview URLs must be explicitly disabled`);
  }
  if (!isDeepStrictEqual(worker.assets?.runWorkerFirst, ["/api/*"])) {
    throw new Error("Browser navigations under /api must run the Worker first");
  }
  if (worker.assets?.notFoundHandling !== "single-page-application") {
    throw new Error(
      `${expectedName} must serve assets as a single-page application`,
    );
  }
  if (!worker.env?.ASSETS || worker.env.ASSETS.type !== "assets") {
    throw new Error(`${expectedName} must define the ASSETS binding`);
  }
}

export function validateDefaultWorker(worker: WorkerConfig): void {
  validateWorker(worker, defaultWorkerName);
  if (
    worker.domains?.length ||
    worker.triggers?.length ||
    Object.entries(worker.env ?? {}).some(
      ([name, binding]) => name !== "ASSETS" && binding,
    )
  ) {
    throw new Error(
      "The default Worker must have only the ASSETS binding and no domains or triggers",
    );
  }
}

function readWorker(directory: string) {
  const worker = JSON.parse(
    readFileSync(join(directory, configFile), "utf8"),
  ) as WorkerConfig & {
    manifest?: { mainModule?: string };
  };
  const date = worker.compatibilityDate;
  if (
    !worker.manifest?.mainModule ||
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("Incompatible Worker Build Output");
  return worker;
}

export function configureWorker(directory: string, settings: Settings) {
  const built = readWorker(directory);
  validateDefaultWorker(built);
  writeFileSync(
    join(directory, configFile),
    JSON.stringify({ ...built, ...settings }),
  );
  return settings.env.DB.id;
}

function checkedSecrets(file: string, settings: Settings) {
  const path = realpathSync(file);
  const names = Object.entries(settings.env)
    .filter(([, binding]) => binding.type === "secret")
    .map(([name]) => name);
  let secrets: Record<string, unknown> | null;
  try {
    secrets = JSON.parse(readFileSync(path, "utf8")) as Record<
      string,
      unknown
    > | null;
  } catch {
    throw new Error("Cannot read secrets as JSON");
  }
  if (
    !path.endsWith(".json") ||
    !secrets ||
    Object.keys(secrets).length !== names.length ||
    names.some(
      (name) => typeof secrets[name] !== "string" || !secrets[name].trim(),
    )
  )
    throw new Error(
      `Expected a JSON file containing only these nonempty secrets: ${names.join(", ")}`,
    );
  return path;
}

export function configuredWorker(directory: string, settings: Settings) {
  const worker = readWorker(directory);
  validateWorker(worker, settings.name);
  if (
    !isDeepStrictEqual(worker.env, settings.env) ||
    !isDeepStrictEqual(worker.domains, settings.domains) ||
    !isDeepStrictEqual(worker.triggers, settings.triggers)
  )
    throw new Error(
      "Configured Worker does not match the trusted target; check D1 and bindings",
    );
  return worker;
}

export function deployWorker(
  directory: string,
  settings: Settings,
  args: string[],
  cf = "cf",
) {
  const { values } = parseArgs({
    args,
    options: {
      tag: { type: "string" },
      "secrets-file": { type: "string" },
      maintenance: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const tag = values.tag;
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag))
    throw new Error("Expected --tag vMAJOR.MINOR.PATCH");
  const secrets = values["secrets-file"];
  if (!values["dry-run"] && !secrets)
    throw new Error("Expected --secrets-file for live deployment");
  using deployment = mkdtempDisposableSync(join(tmpdir(), "worker-deploy-"));
  cpSync(join(directory, output), join(deployment.path, output), {
    recursive: true,
  });
  const worker = configuredWorker(deployment.path, settings);
  const sha = readFileSync(join(directory, "commit"), "utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Invalid release commit");
  worker.env = {
    ...worker.env,
    APP_VERSION: { type: "text", value: tag },
    GIT_SHA: { type: "text", value: sha },
    MAINTENANCE_MODE: {
      type: "text",
      value: String(values.maintenance ?? false),
    },
  };
  writeFileSync(join(deployment.path, configFile), JSON.stringify(worker));
  execFileSync(
    cf,
    [
      "deploy",
      "--prebuilt",
      "--no-provision",
      ...(secrets ? ["--secrets-file", checkedSecrets(secrets, settings)] : []),
      ...(values["dry-run"] ? ["--dry-run"] : []),
    ],
    { cwd: deployment.path, stdio: "inherit" },
  );
}
