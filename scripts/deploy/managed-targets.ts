import identities from "../../deployments/managed.json" with { type: "json" };
import { workerSettings } from "./deploy-worker.ts";
import { developmentEnvironment } from "./worker-defaults.ts";

const maxEnvironmentNameLength = 63;
const environmentNamePattern = /^[a-z][a-z0-9-]*$/;
const registryFileStem = "managed";
export const listTargetsOption = "list";
const reservedTargetNames = new Set<string>([
  developmentEnvironment,
  registryFileStem,
  listTargetsOption,
]);

export type DeploymentTarget = keyof typeof identities;

export function isDeploymentTarget(name: string): name is DeploymentTarget {
  return Object.hasOwn(identities, name);
}

export function isValidEnvironmentName(name: string) {
  return (
    name.length <= maxEnvironmentNameLength && environmentNamePattern.test(name)
  );
}

// Only reviewed keys can select a file. A target file cannot approve its own
// Worker, database or runtime environment.
export const targetNames = Object.keys(identities).filter(isDeploymentTarget);
if (
  !targetNames.length ||
  targetNames.some(
    (name) => !isValidEnvironmentName(name) || reservedTargetNames.has(name),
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
