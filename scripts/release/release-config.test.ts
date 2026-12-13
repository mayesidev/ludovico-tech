import { analyzeCommits } from "@semantic-release/commit-analyzer";
import { generateNotes } from "@semantic-release/release-notes-generator";
import { describe, expect, it, vi } from "vitest";

type PluginOptions =
  Parameters<typeof analyzeCommits>[0] | Parameters<typeof generateNotes>[0];
interface ReleaseConfig {
  plugins: (string | [string, PluginOptions])[];
}

const { default: releaseConfig } = (await import(
  new URL("../../release.config.mjs", import.meta.url).href
)) as {
  default: ReleaseConfig;
};
const pluginOptions = (name: string) => {
  const plugin = releaseConfig.plugins.find(
    (entry) => (Array.isArray(entry) ? entry[0] : entry) === name,
  );
  if (!plugin) throw new Error(`Missing release plugin: ${name}`);
  return typeof plugin === "string" ? {} : plugin[1];
};

const releaseFor = (message: string) =>
  analyzeCommits(pluginOptions("@semantic-release/commit-analyzer"), {
    commits: [{ message }],
    cwd: process.cwd(),
    logger: { log: vi.fn() },
  });

const notesFor = (message: string) =>
  generateNotes(pluginOptions("@semantic-release/release-notes-generator"), {
    commits: [{ hash: "1111111111111111111111111111111111111111", message }],
    cwd: process.cwd(),
    lastRelease: {
      gitHead: "0000000000000000000000000000000000000000",
      gitTag: "v1.0.0",
    },
    nextRelease: {
      gitHead: "1111111111111111111111111111111111111111",
      gitTag: "v1.0.1",
      version: "1.0.1",
    },
    options: {
      repositoryUrl: "https://github.com/mayesidev/ludovico-tech.git",
    },
  });

describe("semantic release configuration", () => {
  it("renders release notes with the configured preset and writer", async () => {
    const notes = await notesFor("fix(release): validate release notes");

    expect(notes).toContain("### Bug Fixes");
    expect(notes).toContain("validate release notes");
  });

  it.each([
    ["feat: support shared collections", "minor"],
    ["fix: preserve collection order", "patch"],
    ["perf(api)!: retire a supported endpoint", "major"],
    [
      "fix(api): enforce request validation\n\nBREAKING CHANGE: legacy request input is no longer accepted",
      "major",
    ],
    ["refactor: reorganize runtime code", "patch"],
    ["docs: clarify deployment behavior", null],
  ])("analyzes %j as %s", async (message, expected) => {
    await expect(releaseFor(message)).resolves.toBe(expected);
  });
});
