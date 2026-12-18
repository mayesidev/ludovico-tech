import { describe, expect, it, vi } from "vitest";
import { deployedRevision } from "./deployed-revision";

const release = {
  ok: true,
  environment: "production",
  version: "v17.0.21",
};
const commit = "a".repeat(40);

describe("deployed release selection", () => {
  it.each([
    ["production", "ludovicotech.com"],
    ["production-family-bonding", "familybonding.ludovicotech.com"],
  ])(
    "uses the verified live tag for %s rather than main",
    async (target, host) => {
      vi.mocked(fetch).mockResolvedValue(Response.json(release));
      const resolveRef = vi.fn(() => commit);
      await expect(deployedRevision(target, resolveRef)).resolves.toBe(commit);
      expect(fetch).toHaveBeenCalledWith(
        new URL(`https://${host}/api/health`),
        expect.objectContaining({ cache: "no-store", redirect: "error" }),
      );
      expect(resolveRef).toHaveBeenCalledWith(`refs/tags/${release.version}`);
    },
  );

  it.each([
    { ok: false },
    { environment: "staging" },
    { version: "main" },
    { version: null },
    { commit: "HEAD" },
    { commit: [commit] },
  ])(
    "rejects untrusted release metadata %j before invoking git",
    async (override) => {
      vi.mocked(fetch).mockResolvedValue(
        Response.json({ ...release, ...override }),
      );
      const resolveRef = vi.fn(() => commit);
      await expect(
        deployedRevision("production", resolveRef),
      ).rejects.toThrow();
      expect(resolveRef).not.toHaveBeenCalled();
    },
  );

  it("accepts a matching commit from an older release", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ ...release, commit }));
    await expect(deployedRevision("production", () => commit)).resolves.toBe(
      commit,
    );
  });

  it("rejects a tag that does not resolve to a commit SHA", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json(release));
    await expect(deployedRevision("production", () => "HEAD")).rejects.toThrow(
      "Invalid release tag revision",
    );
  });

  it("does not substitute main if the tag or health check is wrong", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ ...release, commit }))
      .mockResolvedValueOnce(Response.json(release, { status: 503 }));
    const resolveRef = vi.fn(() => "c".repeat(40));
    await expect(deployedRevision("production", resolveRef)).rejects.toThrow(
      "does not match",
    );
    await expect(deployedRevision("production", resolveRef)).rejects.toThrow(
      "health check failed",
    );
    expect(resolveRef).toHaveBeenCalledTimes(1);
  });

  it.each(["main", "staging"])("never probes %s", async (target) => {
    await expect(deployedRevision(target)).rejects.toThrow("Unknown");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed on missing tags and unreachable sites", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json(release))
      .mockRejectedValueOnce(new Error("timeout"));
    const missingTag = () => {
      throw new Error("missing tag");
    };
    await expect(deployedRevision("production", missingTag)).rejects.toThrow(
      "missing tag",
    );
    await expect(deployedRevision("production", missingTag)).rejects.toThrow(
      "timeout",
    );
  });
});
