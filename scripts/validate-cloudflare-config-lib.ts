import type { ConfigContext, WorkerConfig } from "cf/config";

const deploymentEnvironments = {
  staging: {
    mode: "staging",
    domain: "staging.ludovicotech.com",
    databaseIdPlaceholder: "22222222-2222-2222-2222-222222222222",
  },
  production: {
    mode: "prod",
    domain: "ludovicotech.com",
    databaseIdPlaceholder: "11111111-1111-1111-1111-111111111111",
  },
  "production-family-bonding": {
    mode: "production-family-bonding",
    domain: "familybonding.ludovicotech.com",
    databaseIdPlaceholder: "33333333-3333-3333-3333-333333333333",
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

export function cloudflareMode(environment: string) {
  if (environment === "development") return "dev";
  if (isDeploymentTarget(environment))
    return deploymentEnvironments[environment].mode;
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

function validateDefaultWorker(worker: WorkerConfig): void {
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
  const { APP_ENV, AUTH_MODE, DB, CF_VERSION_METADATA } = worker.env ?? {};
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
  const d1Bindings = entries.filter(
    ([, binding]) => binding && binding.type === "d1",
  );
  if (!DB || DB.type !== "d1" || d1Bindings.length !== 1) {
    throw new Error(`${target} must define exactly one DB binding`);
  }
  if (DB.name !== workerName) {
    throw new Error(`${target} D1 name must be ${workerName}`);
  }
  if (!DB.id || !UUID_PATTERN.test(DB.id)) {
    throw new Error(`${target} D1 ID must be a UUID`);
  }
  if (development && (DB.id !== DEVELOPMENT_DATABASE_ID || DB.dev?.remote)) {
    throw new Error("Development must use the inert local-only D1 ID");
  }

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

  return DB.id.toLowerCase();
}

export function validateCloudflareConfig(
  config: (context: ConfigContext) => { worker: WorkerConfig },
  deploymentTargets: ReadonlySet<DeploymentTarget> = new Set(),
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
    const { mode, domain, databaseIdPlaceholder } =
      deploymentEnvironments[target];
    const { worker } = config({ mode, isPreview: false });
    const databaseId = validateEnvironment(worker, target, domain);
    if (databaseIds.has(databaseId)) {
      throw new Error(
        "Development and every deployment target must use distinct D1 IDs",
      );
    }
    databaseIds.add(databaseId);
    if (deploymentTargets.has(target) && databaseId === databaseIdPlaceholder) {
      throw new Error(
        `${target} D1 is not provisioned; replace the sentinel with the dedicated database ID`,
      );
    }
  }
}
