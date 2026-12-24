import { readFileSync } from "node:fs";
import cloudflareConfig from "../../cloudflare.config.ts";
import { workerSettings } from "./deploy-worker.ts";
import { targetNames, type DeploymentTarget } from "./managed-targets.ts";
import {
  developmentEnvironment,
  developmentTarget,
  productionMode,
} from "./worker-defaults.ts";

export type Environment = typeof developmentEnvironment | DeploymentTarget;

export {
  isDeploymentTarget,
  type DeploymentTarget,
} from "./managed-targets.ts";

// Keep the inputs checked during validation and used for deployment identical.
const targets = new Map(
  targetNames.map((target) => {
    const file = new URL(`../../deployments/${target}.json`, import.meta.url);
    return [target, JSON.parse(readFileSync(file, "utf8")) as unknown] as const;
  }),
);

export function managedSettings(target: DeploymentTarget) {
  return workerSettings(targets.get(target));
}

export function managedWorker(target: Environment) {
  if (target === developmentEnvironment)
    return cloudflareConfig({ mode: developmentTarget.mode, isPreview: false })
      .worker;
  return {
    ...cloudflareConfig({ mode: productionMode, isPreview: false }).worker,
    ...managedSettings(target),
  };
}
