import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import cloudflareConfig from "../cloudflare.config.ts";
import {
  configFile,
  configureWorker,
  deployWorker,
  workerSettings,
} from "./deploy-worker.ts";
import { isDeploymentTarget, managedTargets } from "./managed-config.ts";
import { deploymentDatabaseId, isReleaseTag } from "./release-gates.ts";
import { validateCloudflareConfig } from "./validate-cloudflare-config-lib.ts";

const [command, target, ...args] = process.argv.slice(2);
const {
  RELEASE_DIR: directory,
  RELEASE_SHA: sha,
  RELEASE_TAG: tag,
} = process.env;
if (!directory || !isDeploymentTarget(target))
  throw new Error("Invalid managed deployment target");
validateCloudflareConfig();
const settings = workerSettings(managedTargets[target]);
const configuredDatabase = () =>
  deploymentDatabaseId(
    readFileSync(join(directory, configFile), "utf8"),
    target,
  );
if (command === "configure" && !args.length) {
  const { worker } = cloudflareConfig({ mode: "production", isPreview: false });
  configureWorker(directory, settings, worker.compatibilityDate);
  console.log(configuredDatabase());
} else if (command === "deploy" && tag && isReleaseTag(tag)) {
  if (
    sha !== readFileSync(join(directory, "commit"), "utf8").trim() ||
    configuredDatabase() !== process.env.DEPLOYMENT_DATABASE_ID
  )
    throw new Error("Release or D1 identity changed after configuration");
  deployWorker(
    directory,
    settings,
    [...args, "--tag", tag],
    resolve("node_modules/.bin/cf"),
  );
} else throw new Error("Expected configure or deploy with a verified release");
