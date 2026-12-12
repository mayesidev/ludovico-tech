import cloudflareConfig from "../cloudflare.config";

const hostedWorker = (mode: string) => {
  const { worker } = cloudflareConfig({ mode, isPreview: false });
  if (!("DB" in worker.env) || !worker.env.DB.id) {
    throw new Error(`Missing D1 binding for ${mode}`);
  }
  return { name: worker.name, databaseId: worker.env.DB.id };
};

export const deploymentWorkers = {
  staging: hostedWorker("staging"),
  production: hostedWorker("prod"),
  "production-family-bonding": hostedWorker("production-family-bonding"),
};
