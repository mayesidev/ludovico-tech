import type { ConfigContext, WorkerConfig } from "cf/config";
import { deploymentTarget } from "./release-gates.ts";

const deploymentEnvironments = {
  staging: {
    mode: "staging",
    domain: "staging.ludovicotech.com",
  },
  production: {
    mode: "prod",
    domain: "ludovicotech.com",
  },
  "production-family-bonding": {
    mode: "production-family-bonding",
    domain: "familybonding.ludovicotech.com",
  },
} as const;

const DEVELOPMENT_DATABASE_ID = "00000000-0000-4000-8000-000000000001";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVELOPMENT_SECRETS = ["TMDB_READ_ACCESS_TOKEN"];
const DEPLOYED_SECRETS = [
  ...DEVELOPMENT_SECRETS,
  "ALLOWED_EMAILS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
];

export type DeploymentTarget = keyof typeof deploymentEnvironments;

export function isDeploymentTarget(target: string): target is DeploymentTarget {
  return Object.hasOwn(deploymentEnvironments, target);
}

export function cloudflareMode(environment: "development" | DeploymentTarget) {
  return environment === "development"
    ? "dev"
    : deploymentEnvironments[environment].mode;
}

export function validatedD1Database(
  worker: WorkerConfig,
  target: "development" | DeploymentTarget,
) {
  const local = target === "development";
  const workerName = `ludovico-tech-${target}`;
  const database = worker.env?.DB;
  const d1Bindings = Object.values(worker.env ?? {}).filter(
    (binding) => binding && binding.type === "d1",
  );
  if (!database || database.type !== "d1" || d1Bindings.length !== 1) {
    throw new Error(`${target} must define exactly one DB binding`);
  }
  if (worker.name !== workerName || database.name !== workerName) {
    throw new Error(`${target} D1 name must be ${workerName}`);
  }
  if (!database.id || !UUID_PATTERN.test(database.id)) {
    throw new Error(`${target} D1 ID must be a UUID`);
  }
  if (local) {
    if (database.id !== DEVELOPMENT_DATABASE_ID || database.dev?.remote) {
      throw new Error("Development must use the inert local-only D1 ID");
    }
  } else if (database.id !== deploymentTarget(target).databaseId) {
    throw new Error(`D1 database ID does not match ${target}`);
  }
  return { id: database.id, name: database.name, local };
}

function validateWorker(worker: WorkerConfig, expectedName: string): void {
  if (worker.name !== expectedName) {
    throw new Error(`Worker name must be ${expectedName}`);
  }
  if (worker.workersDev !== false) {
    throw new Error(`${expectedName} workers.dev exposure must be disabled`);
  }
  if (worker.previewUrls !== false) {
    throw new Error(`${expectedName} preview URLs must be explicitly disabled`);
  }
  if (
    JSON.stringify(worker.assets?.runWorkerFirst) !== JSON.stringify(["/api/*"])
  ) {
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
  validateWorker(worker, "ludovico-tech");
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

function validateEnvironment(
  worker: WorkerConfig,
  target: "development" | DeploymentTarget,
  expectedDomain?: string,
): string {
  const workerName = `ludovico-tech-${target}`;
  validateWorker(worker, workerName);

  const development = target === "development";
  const { APP_ENV, AUTH_MODE, CF_VERSION_METADATA } = worker.env ?? {};
  const appEnvironment =
    target === "production-family-bonding" ? "production" : target;
  if (
    !APP_ENV ||
    APP_ENV.type !== "text" ||
    APP_ENV.value !== appEnvironment ||
    !AUTH_MODE ||
    AUTH_MODE.type !== "text" ||
    AUTH_MODE.value !== (development ? "development" : "google")
  ) {
    throw new Error(`${target} runtime variables are not fail-closed`);
  }
  if (!CF_VERSION_METADATA || CF_VERSION_METADATA.type !== "version-metadata") {
    throw new Error(`${target} must define the CF_VERSION_METADATA binding`);
  }

  const domains = worker.domains ?? [];
  const [domain] = domains;
  if (
    domains.length !== (expectedDomain ? 1 : 0) ||
    (domain !== expectedDomain &&
      (typeof domain !== "object" ||
        domain.hostname !== expectedDomain ||
        domain.production !== true ||
        domain.previews !== false))
  ) {
    throw new Error(`${target} custom domain is incorrect`);
  }

  const workerTriggers = worker.triggers ?? [];
  const [trigger] = workerTriggers;
  if (
    development
      ? workerTriggers.length !== 0
      : workerTriggers.length !== 1 ||
        trigger?.type !== "scheduled" ||
        trigger.schedule !== "*/15 * * * *"
  ) {
    throw new Error(`${target} TMDB refresh schedule is incorrect`);
  }

  const entries = Object.entries(worker.env ?? {});
  const secretLikeVars = entries.some(
    ([name, binding]) =>
      binding &&
      (binding.type === "text" || binding.type === "json") &&
      /(TOKEN|SECRET|PASSWORD|ALLOWED_EMAILS|CLIENT_ID)/i.test(name),
  );
  if (secretLikeVars) {
    throw new Error(`${target} contains secret-like values in public vars`);
  }

  const requiredSecrets = development ? DEVELOPMENT_SECRETS : DEPLOYED_SECRETS;
  const secretNames = entries
    .filter(([, binding]) => binding && binding.type === "secret")
    .map(([name]) => name);
  if (
    secretNames.length !== requiredSecrets.length ||
    !requiredSecrets.every((name) => secretNames.includes(name))
  ) {
    throw new Error(`${target} secret allowlist is incorrect`);
  }

  return validatedD1Database(worker, target).id;
}

export function validateCloudflareConfig(
  config: (context: ConfigContext) => { worker: WorkerConfig },
): void {
  validateDefaultWorker(config({ mode: undefined, isPreview: false }).worker);
  validateDefaultWorker(
    config({ mode: "production", isPreview: false }).worker,
  );

  const localWorker = config({ mode: "dev", isPreview: false }).worker;
  const databaseIds = new Set([
    validateEnvironment(localWorker, "development"),
  ]);

  for (const target of Object.keys(deploymentEnvironments).filter(
    isDeploymentTarget,
  )) {
    const { mode, domain } = deploymentEnvironments[target];
    const { worker } = config({ mode, isPreview: false });
    const databaseId = validateEnvironment(worker, target, domain);
    if (databaseIds.has(databaseId)) {
      throw new Error(
        "Development and every deployment target must use distinct D1 IDs",
      );
    }
    databaseIds.add(databaseId);
  }
}
