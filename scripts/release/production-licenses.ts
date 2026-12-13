import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const allowedLicenses = new Set(["Apache-2.0", "ISC", "MIT"]);

export const assertAllowedProductionLicenses = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Production license report is invalid");
  }
  const licenses = Object.keys(value);
  if (!licenses.length) throw new Error("Production license report is empty");
  if (
    Object.values(value).some(
      (dependencies) =>
        !Array.isArray(dependencies) || dependencies.length === 0,
    )
  ) {
    throw new Error("Production license report contains invalid entries");
  }
  const disallowed = licenses.filter(
    (license) => !allowedLicenses.has(license),
  );
  if (disallowed.length) {
    throw new Error(
      `Production dependencies require license review: ${disallowed.sort().join(", ")}`,
    );
  }
};

const packageNotice = (directory: string) => {
  const { name, version, license } = z
    .object({
      name: z.string().min(1),
      version: z.string().min(1),
      license: z.string().min(1),
    })
    .parse(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")));
  if (!allowedLicenses.has(license))
    throw new Error(`License review required for ${name}: ${license}`);

  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const licenses = files
    .filter((file) => /^(licen[cs]e|copying)([.-]|$)/i.test(file))
    .map((file) => join(directory, file));
  // The validator's npm tarball omits https://github.com/honojs/middleware/blob/main/LICENSE.
  if (!licenses.length && name === "@hono/zod-validator" && license === "MIT")
    licenses.push(
      join(import.meta.dirname, "licenses/hono-middleware.LICENSE"),
    );
  if (!licenses.length)
    throw new Error(`Missing license text for ${name}@${version}`);
  const notices = files
    .filter((file) => /^notice([.-]|$)/i.test(file))
    .map((file) => join(directory, file));
  const texts = [...licenses, ...notices].map((file) => {
    const text = readFileSync(file, "utf8").trim();
    if (!text)
      throw new Error(`Empty license or notice for ${name}@${version}`);
    return text;
  });
  return [`${name}@${version} (${license})`, ...texts].join("\n\n");
};

export const thirdPartyNotices = (report: unknown) => {
  assertAllowedProductionLicenses(report);
  const groups = z
    .record(
      z.string(),
      z.array(z.object({ paths: z.array(z.string().min(1)).nonempty() })),
    )
    .parse(report);
  const directories = Object.values(groups)
    .flat()
    .flatMap((pkg) => pkg.paths);
  // The generated stylesheet, preload polyfill and module helpers also ship to browsers.
  const vite = import.meta.resolve("vite/package.json");
  directories.push(
    dirname(fileURLToPath(import.meta.resolve("tailwindcss/package.json"))),
    dirname(fileURLToPath(vite)),
    dirname(createRequire(vite).resolve("rolldown/package.json")),
  );
  return (
    [...new Set(directories.map(packageNotice))].sort().join("\n\n---\n\n") +
    "\n"
  );
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const report = execFileSync(
    "pnpm",
    ["licenses", "list", "--prod", "--json"],
    {
      cwd: join(import.meta.dirname, "../.."),
      encoding: "utf8",
    },
  );
  const notices = thirdPartyNotices(JSON.parse(report));
  if (process.argv[2]) writeFileSync(process.argv[2], notices);
}
