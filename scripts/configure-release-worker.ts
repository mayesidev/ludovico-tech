import type { WorkerConfig } from "cf/config";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import cloudflareConfig from "../cloudflare.config.ts";
import { deploymentDatabaseId } from "./release-gates.ts";
import {
  cloudflareMode,
  isDeploymentTarget,
  validateCloudflareConfig,
  validateDefaultWorker,
} from "./validate-cloudflare-config-lib.ts";

const [directory, target] = process.argv.slice(2);
if (!directory || !isDeploymentTarget(target)) {
  throw new Error("Usage: configure-release-worker.ts DIRECTORY TARGET");
}

validateCloudflareConfig(cloudflareConfig);
const { worker }: { worker: WorkerConfig } = cloudflareConfig({
  mode: cloudflareMode(target),
  isPreview: false,
});
const file = join(
  directory,
  ".cloudflare/output/v1/workers/default/worker.config.json",
);
const built = JSON.parse(readFileSync(file, "utf8")) as WorkerConfig & {
  manifest?: { mainModule?: string };
};
validateDefaultWorker(built);
if (
  !built.manifest?.mainModule ||
  built.compatibilityDate !== worker.compatibilityDate
) {
  throw new Error("Incompatible Worker Build Output");
}

const configured = JSON.stringify({
  ...built,
  name: worker.name,
  domains: worker.domains,
  triggers: worker.triggers,
  env: worker.env,
});
const databaseId = deploymentDatabaseId(configured, target);
writeFileSync(file, configured);
console.log(databaseId);
