import { bindings, defineConfig, triggers, type WorkerConfig } from "cf/config";

const deploymentTargets = {
  staging: {
    name: "ludovico-tech-staging",
    domain: "staging.ludovicotech.com",
    databaseId: "52c09893-fe99-4629-9150-ab642540171a",
    appEnvironment: "staging",
  },
  prod: {
    name: "ludovico-tech-production",
    domain: "ludovicotech.com",
    databaseId: "a93c4d94-63a6-48fd-8ce0-3e9cc8dd8987",
    appEnvironment: "production",
  },
  "production-family-bonding": {
    name: "ludovico-tech-production-family-bonding",
    domain: "familybonding.ludovicotech.com",
    databaseId: "254e9677-810f-412c-b941-1052ca80cb50",
    appEnvironment: "production",
  },
} as const;

const worker = {
  compatibilityDate: "2026-08-03",
  entrypoint: "./src/worker/index.ts",
  workersDev: false,
  previewUrls: false,
  observability: { enabled: true },
  assets: {
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api/*"],
  },
} satisfies Omit<WorkerConfig, "name">;

const commonBindings = {
  ASSETS: bindings.assets(),
  CF_VERSION_METADATA: bindings.versionMetadata(),
  TMDB_READ_ACCESS_TOKEN: bindings.secret(),
};

export default defineConfig(({ mode }) => {
  if (mode === "dev") {
    return {
      worker: {
        ...worker,
        name: "ludovico-tech-development",
        env: {
          ...commonBindings,
          APP_ENV: bindings.text("development"),
          AUTH_MODE: bindings.text("development"),
          DB: bindings.d1({
            name: "ludovico-tech-development",
            // Match the existing local D1 store used by the Wrangler operator commands.
            id: "ludovico-tech-development-local",
          }),
        },
      },
    };
  }

  if (
    mode === "staging" ||
    mode === "prod" ||
    mode === "production-family-bonding"
  ) {
    const target = deploymentTargets[mode];
    return {
      worker: {
        ...worker,
        name: target.name,
        domains: [target.domain],
        triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
        env: {
          ...commonBindings,
          APP_ENV: bindings.text(target.appEnvironment),
          AUTH_MODE: bindings.text("google"),
          DB: bindings.d1({ name: target.name, id: target.databaseId }),
          GOOGLE_CLIENT_ID: bindings.secret(),
          GOOGLE_CLIENT_SECRET: bindings.secret(),
          GOOGLE_REDIRECT_URI: bindings.secret(),
          ALLOWED_EMAILS: bindings.secret(),
        },
      },
    };
  }

  if (mode === "production" || mode === undefined) {
    return {
      worker: {
        ...worker,
        name: "ludovico-tech",
        env: { ASSETS: bindings.assets() },
      },
    };
  }

  throw new Error(`Unknown Cloudflare mode: ${mode}`);
});
