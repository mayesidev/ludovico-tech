import {
  managedTargets,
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
  const { worker, databaseId, domain } = managedTargets[target];
  return {
    name: worker,
    databaseId,
    domain,
  };
};

export const deploymentWorkers = {
  staging: hostedWorker("staging"),
  production: hostedWorker("production"),
  "production-family-bonding": hostedWorker("production-family-bonding"),
};
