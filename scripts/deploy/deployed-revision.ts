import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deploymentTarget, isGitSha, isReleaseTag } from "./release-gates.ts";

const resolveCommit = (ref: string) =>
  execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
    encoding: "utf8",
  }).trim();

export const deployedRevision = async (
  target: string,
  resolveRef = resolveCommit,
) => {
  if (target !== "production" && target !== "production-family-bonding") {
    throw new Error("Unknown production audit target");
  }

  const { origin, runtimeEnvironment } = deploymentTarget(target);
  const response = await fetch(new URL("/api/health", origin), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${target} health check failed`);
  const health = await response.json<Record<string, unknown> | null>();
  if (
    health?.ok !== true ||
    health.environment !== runtimeEnvironment ||
    typeof health.version !== "string" ||
    !isReleaseTag(health.version) ||
    (health.commit !== undefined && !isGitSha(health.commit))
  ) {
    throw new Error(`${target} did not identify an active release`);
  }
  const revision = resolveRef(`refs/tags/${health.version}`);
  if (!isGitSha(revision)) throw new Error("Invalid release tag revision");
  // Older Workers also report a commit. Reject conflicting release metadata.
  if (health.commit !== undefined && health.commit !== revision) {
    throw new Error(`${target} commit does not match its release tag`);
  }
  return revision;
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(await deployedRevision(process.argv[2]));
}
