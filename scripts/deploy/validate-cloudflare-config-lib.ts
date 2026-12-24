import type { WorkerConfig } from "cf/config";
import cloudflareConfig from "../../cloudflare.config.ts";
import { validateDefaultWorker, validateWorker } from "./deploy-worker.ts";
import { managedWorker, type DeploymentTarget } from "./managed-config.ts";
import { deploymentTarget, targetNames } from "./managed-targets.ts";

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

function validatedD1Database(
  worker: WorkerConfig,
  target: "development" | DeploymentTarget,
) {
  const local = target === "development";
  const expected = local
    ? {
        worker: "ludovico-tech-development",
        databaseName: "ludovico-tech-development",
        databaseId: DEVELOPMENT_DATABASE_ID,
      }
    : deploymentTarget(target);
  const database = worker.env?.DB;
  const d1Bindings = Object.values(worker.env ?? {}).filter(
    (binding) => binding && binding.type === "d1",
  );
  if (!database || database.type !== "d1" || d1Bindings.length !== 1) {
    throw new Error(`${target} must define exactly one DB binding`);
  }
  if (
    worker.name !== expected.worker ||
    database.name !== expected.databaseName
  ) {
    throw new Error(
      `${target} Worker or D1 name does not match the approved target`,
    );
  }
  if (!database.id || !UUID_PATTERN.test(database.id)) {
    throw new Error(`${target} D1 ID must be a UUID`);
  }
  if (local) {
    if (database.id !== expected.databaseId || database.dev?.remote) {
      throw new Error("Development must use the inert local-only D1 ID");
    }
  } else if (database.id !== expected.databaseId) {
    throw new Error(`D1 database ID does not match ${target}`);
  }
  return { id: database.id, local };
}

function validateEnvironment(
  worker: WorkerConfig,
  target: "development" | DeploymentTarget,
  expectedDomain?: string,
) {
  const workerName =
    target === "development"
      ? "ludovico-tech-development"
      : deploymentTarget(target).worker;
  validateWorker(worker, workerName);

  const development = target === "development";
  const { APP_ENV, AUTH_MODE, CF_VERSION_METADATA } = worker.env ?? {};
  const appEnvironment = development
    ? "development"
    : deploymentTarget(target).runtimeEnvironment;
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

  return validatedD1Database(worker, target);
}

export function validateCloudflareConfig(
  config: (
    target: "development" | DeploymentTarget,
  ) => WorkerConfig = managedWorker,
) {
  validateDefaultWorker(
    cloudflareConfig({ mode: undefined, isPreview: false }).worker,
  );
  validateDefaultWorker(
    cloudflareConfig({ mode: "production", isPreview: false }).worker,
  );

  const localWorker = config("development");
  const local = validateEnvironment(localWorker, "development");
  const databases = new Map([["development", local]]);
  const databaseIds = new Set([local.id.toLowerCase()]);

  const workers = new Set([localWorker.name]);
  const domains = new Set<string>();
  for (const target of targetNames) {
    const { worker, origin } = deploymentTarget(target);
    const domain = new URL(origin).hostname;
    if (workers.has(worker) || domains.has(domain))
      throw new Error(
        "Deployment targets must use distinct Workers and domains",
      );
    workers.add(worker);
    domains.add(domain);
    const database = validateEnvironment(config(target), target, domain);
    const databaseId = database.id.toLowerCase();
    if (databaseIds.has(databaseId)) {
      throw new Error(
        "Development and every deployment target must use distinct D1 IDs",
      );
    }
    databaseIds.add(databaseId);
    databases.set(target, database);
  }
  return databases;
}
