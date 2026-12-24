// Shared by the Cloudflare config and deployment tooling without loading the
// managed registry into the default build or standalone release.
export const defaultWorkerName = "ludovico-tech";
export const productionMode = "production";
export const hostedAuthMode = "google";
export const refreshSchedule = "*/15 * * * *";

export const developmentEnvironment = "development";
const localResourceName = "ludovico-tech-development";
export const developmentTarget = {
  runtimeEnvironment: developmentEnvironment,
  mode: "dev",
  worker: localResourceName,
  databaseName: localResourceName,
  databaseId: "00000000-0000-4000-8000-000000000001",
} as const;
