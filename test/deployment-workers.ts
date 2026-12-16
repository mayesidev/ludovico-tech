import {
  managedSettings,
  type DeploymentTarget,
} from "../scripts/deploy/managed-config";

export const portableWorker = () => ({
  name: "ludovico-tech",
  compatibilityDate: "2026-01-15",
  assets: {
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api/*"],
  },
  workersDev: false,
  previewUrls: false,
  env: { ASSETS: { type: "assets" } },
  manifest: {
    type: "partial",
    mainModule: "index.js",
    modules: { "additional.wasm": "compiled-wasm" },
  },
});

const hostedWorker = (target: DeploymentTarget) => {
  const { name, env, domains } = managedSettings(target);
  return {
    name,
    databaseId: env.DB.id,
    databaseName: env.DB.name,
    domain: domains[0],
  };
};

export const deploymentWorkers = {
  staging: hostedWorker("staging"),
  production: hostedWorker("production"),
  "production-family-bonding": hostedWorker("production-family-bonding"),
};
