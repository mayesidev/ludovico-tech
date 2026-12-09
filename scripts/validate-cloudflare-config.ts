import cloudflareConfig from "../cloudflare.config";

import {
  isDeploymentTarget,
  validateCloudflareConfig,
  type DeploymentTarget,
} from "./validate-cloudflare-config-lib";

const deploymentTargets = new Set<DeploymentTarget>();
for (const argument of process.argv.slice(2)) {
  const target = argument.startsWith("--") ? argument.slice(2) : "";
  if (!isDeploymentTarget(target)) {
    throw new Error(`Unknown deployment target ${argument}`);
  }
  deploymentTargets.add(target);
}

validateCloudflareConfig(cloudflareConfig, deploymentTargets);

console.log("Cloudflare Worker and D1 environment configuration is isolated");
