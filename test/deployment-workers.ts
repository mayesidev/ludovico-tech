import deploymentWorkers from "../deployments/managed.json" with { type: "json" };
import { targetNames } from "../scripts/deploy/managed-targets";

export { deploymentWorkers };

export const hostedTargets = targetNames.map((target) => ({
  target,
  ...deploymentWorkers[target],
  baseUrl: `https://${deploymentWorkers[target].domain}`,
}));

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
