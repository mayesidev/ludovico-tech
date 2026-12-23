import identities from "../../deployments/managed.json" with { type: "json" };
import { workerSettings } from "./deploy-worker.ts";

export type DeploymentTarget = keyof typeof identities;

export function isDeploymentTarget(name: string): name is DeploymentTarget {
  return Object.hasOwn(identities, name);
}

export function isValidEnvironmentName(name: string) {
  return /^[a-z][a-z0-9-]{0,62}$/.test(name);
}

// Only reviewed keys can select a file. A target file cannot approve its own
// Worker, database or runtime environment.
export const targetNames = Object.keys(identities).filter(isDeploymentTarget);
if (
  !targetNames.length ||
  targetNames.some(
    (name) =>
      !isValidEnvironmentName(name) ||
      ["development", "managed", "list"].includes(name),
  )
)
  throw new Error("Invalid managed deployment names");

export function deploymentTarget(name: string) {
  if (!isDeploymentTarget(name))
    throw new Error("Deployment target is invalid");
  const { bootstrap, ...identity } = identities[name];
  if (typeof bootstrap !== "boolean")
    throw new Error("Invalid deployment bootstrap policy");
  workerSettings(identity);
  return {
    worker: identity.worker,
    databaseId: identity.databaseId,
    databaseName: identity.databaseName,
    origin: `https://${identity.domain}`,
    runtimeEnvironment: identity.environment,
    bootstrap,
  };
}
