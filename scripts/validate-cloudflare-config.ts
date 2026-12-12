import cloudflareConfig from "../cloudflare.config";

import {
  isDeploymentTarget,
  validateCloudflareConfig,
} from "./validate-cloudflare-config-lib";

for (const argument of process.argv.slice(2)) {
  const target = argument.startsWith("--") ? argument.slice(2) : "";
  if (!isDeploymentTarget(target)) {
    throw new Error(`Unknown deployment target ${argument}`);
  }
}

validateCloudflareConfig(cloudflareConfig);

console.log("Cloudflare Worker and D1 environment configuration is isolated");
