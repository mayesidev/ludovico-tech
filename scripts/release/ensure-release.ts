import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { isReleaseTag } from "../deploy/release-gates.ts";

const releaseSchema = z.object({
  id: z.int().positive(),
  tag_name: z.string(),
  name: z.string().nullable(),
  target_commitish: z.string(),
  author: z.object({ login: z.string() }),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      id: z.int().positive(),
      name: z.string(),
      state: z.string(),
      size: z.int().nonnegative(),
      digest: z.string().nullish(),
    }),
  ),
});
type Release = z.infer<typeof releaseSchema>;

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();

async function api(
  path: string,
  method = "GET",
  body?: Record<string, string | boolean> | Uint8Array<ArrayBuffer>,
) {
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token } = process.env;
  if (!repo || !token) throw new Error("Missing GitHub release credentials");
  const upload = body instanceof Uint8Array;
  const host = upload ? "uploads.github.com" : "api.github.com";
  const response = await fetch(`https://${host}/repos/${repo}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": upload ? "application/gzip" : "application/json",
    },
    body: upload ? body : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (
    response.status === 404 &&
    method === "GET" &&
    path.startsWith("releases/tags/")
  )
    return null;
  if (!response.ok)
    throw new Error(`GitHub ${method} ${path} failed (${response.status})`);
  return response.status === 204 ? null : response.json<unknown>();
}

async function findRelease(tag: string) {
  const published = await api(`releases/tags/${tag}`);
  if (published) return releaseSchema.parse(published);

  // The release-by-tag endpoint omits drafts. List with the workflow token.
  const matches: Release[] = [];
  for (let page = 1; ; page++) {
    const releases = z
      .array(z.looseObject({ tag_name: z.string() }))
      .parse(await api(`releases?per_page=100&page=${page}`));
    for (const release of releases)
      if (release.tag_name === tag) matches.push(releaseSchema.parse(release));
    if (releases.length < 100) break;
  }
  if (matches.length > 1)
    throw new Error(`Ambiguous GitHub releases for ${tag}`);
  return matches.at(0);
}

async function ensureRelease(sha: string, archive: string, digest: string) {
  const tags = git("tag", "--points-at", sha, "--list", "v*")
    .split("\n")
    .filter(isReleaseTag);
  if (!tags.length) return;
  if (tags.length !== 1)
    throw new Error("Ambiguous release tags for verified commit");
  const [tag] = tags;
  const name = basename(archive);
  const bytes = readFileSync(archive);
  if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== digest)
    throw new Error("Archive changed after verification");

  const checkTag = async () => {
    const ref = await api(`git/ref/tags/${tag}`);
    if (
      !z
        .object({
          object: z.object({ type: z.literal("commit"), sha: z.literal(sha) }),
        })
        .safeParse(ref).success
    )
      throw new Error(`Remote tag ${tag} does not match the verified commit`);
  };
  const checkPackage = (release: Release) => {
    const assets = release.assets.filter((asset) => asset.name === name);
    if (
      release.tag_name !== tag ||
      release.prerelease ||
      assets.length !== 1 ||
      assets[0].state !== "uploaded" ||
      assets[0].digest !== digest ||
      assets[0].size !== bytes.length
    )
      throw new Error(`Release ${tag} does not contain the verified archive`);
  };

  await checkTag();
  let release = await findRelease(tag);
  if (!release) {
    // Only recreate a missing draft for a tag recorded by semantic-release.
    try {
      const note = git("notes", `--ref=semantic-release-${tag}`, "show", sha);
      z.object({ channels: z.tuple([z.null()]) }).parse(JSON.parse(note));
    } catch {
      throw new Error(`Missing or invalid semantic-release note for ${tag}`);
    }
    release = releaseSchema.parse(
      await api("releases", "POST", {
        tag_name: tag,
        name: tag,
        target_commitish: sha,
        draft: true,
        generate_release_notes: true,
      }),
    );
  }
  const id = release.id;
  const checkDraft = (draft: Release) => {
    if (
      draft.id !== id ||
      !draft.draft ||
      draft.tag_name !== tag ||
      draft.prerelease ||
      draft.name !== tag ||
      draft.author.login !== "github-actions[bot]" ||
      !["main", sha].includes(draft.target_commitish) ||
      draft.assets.some((asset) => asset.name !== name) ||
      draft.assets.length > 1
    )
      throw new Error(`Refusing to publish an unexpected draft for ${tag}`);
  };

  if (release.draft) {
    checkDraft(release);
    const path = `releases/${release.id}`;
    const [asset] = release.assets;
    // GitHub can leave a zero-byte "starter" after an interrupted upload.
    if (!asset || asset.state === "starter") {
      if (asset) {
        if (asset.size) throw new Error("Unexpected partial release asset");
        await api(`releases/assets/${asset.id}`, "DELETE");
      }
      await api(
        `${path}/assets?name=${encodeURIComponent(name)}`,
        "POST",
        bytes,
      );
      release = releaseSchema.parse(await api(path));
      checkDraft(release);
    }
    checkPackage(release);
    await checkTag();
    release = releaseSchema.parse(
      await api(path, "PATCH", { draft: false, make_latest: "legacy" }),
    );
  }
  checkPackage(release);
  if (release.id !== id || release.draft)
    throw new Error(`Release ${tag} was not published`);
  console.log(`Verified published package for ${tag}`);
}

await ensureRelease(process.argv[2], process.argv[3], process.argv[4]);
