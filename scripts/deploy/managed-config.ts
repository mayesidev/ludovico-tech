import { readFileSync } from "node:fs";
import cloudflareConfig from "../../cloudflare.config.ts";
import { workerSettings } from "./deploy-worker.ts";
import { targetNames, type DeploymentTarget } from "./managed-targets.ts";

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

export function managedWorker(target: "development" | DeploymentTarget) {
  if (target === "development")
    return cloudflareConfig({ mode: "dev", isPreview: false }).worker;
  return {
    ...cloudflareConfig({ mode: "production", isPreview: false }).worker,
    ...managedSettings(target),
  };
}
