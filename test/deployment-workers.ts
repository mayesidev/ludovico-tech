import cloudflareConfig from "../cloudflare.config";

export const portableWorker = () => ({
  name: "ludovico-tech",
  compatibilityDate: cloudflareConfig({ mode: "production", isPreview: false })
    .worker.compatibilityDate,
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

const hostedWorker = (mode: string) => {
  const { worker } = cloudflareConfig({ mode, isPreview: false });
  if (!("domains" in worker) || !("DB" in worker.env) || !worker.env.DB.id) {
    throw new Error(`Missing D1 binding for ${mode}`);
  }
  return {
    name: worker.name,
    databaseId: worker.env.DB.id,
    domain: worker.domains[0],
  };
};

export const deploymentWorkers = {
  staging: hostedWorker("staging"),
  production: hostedWorker("prod"),
  "production-family-bonding": hostedWorker("production-family-bonding"),
};
