import cloudflareConfig from "../../cloudflare.config.ts";
import familyBonding from "../../deployments/production-family-bonding.json" with { type: "json" };
import production from "../../deployments/production.json" with { type: "json" };
import staging from "../../deployments/staging.json" with { type: "json" };
import { workerSettings } from "./deploy-worker.ts";

export const managedTargets = {
  staging,
  production,
  "production-family-bonding": familyBonding,
};

export type DeploymentTarget = keyof typeof managedTargets;

export function isDeploymentTarget(target: string): target is DeploymentTarget {
  return Object.hasOwn(managedTargets, target);
}

export function managedWorker(target: "development" | DeploymentTarget) {
  if (target === "development")
    return cloudflareConfig({ mode: "dev", isPreview: false }).worker;
  return {
    ...cloudflareConfig({ mode: "production", isPreview: false }).worker,
    ...workerSettings(managedTargets[target]),
  };
}
