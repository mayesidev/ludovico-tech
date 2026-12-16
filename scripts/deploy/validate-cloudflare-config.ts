import { isDeploymentTarget, targetNames } from "./managed-targets.ts";
import { validateCloudflareConfig } from "./validate-cloudflare-config-lib.ts";

const args = process.argv.slice(2);
const list = args.length === 1 && args[0] === "--list";
for (const argument of list ? [] : args) {
  const target = argument.startsWith("--") ? argument.slice(2) : "";
  if (!isDeploymentTarget(target)) {
    throw new Error(`Unknown deployment target ${argument}`);
  }
}

validateCloudflareConfig();

console.log(
  list
    ? targetNames.join("\n")
    : "Cloudflare Worker and D1 environment configuration is isolated",
);
