import { log } from "node:console";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv } from "node:process";
import semver from "semver";

const versionFile = ".node-version";
const options = { includePrerelease: true };
// GitHub uses numeric bands to display the feed's qualitative severity.
const severityScores = new Map([
  ["critical", "9.5"],
  ["high", "8.0"],
  ["medium", "5.0"],
  ["low", "2.0"],
]);

const [advisoryDirectory, reportPath] = argv.slice(2);
if (!advisoryDirectory || !reportPath) {
  throw new Error(
    "Usage: node scripts/node-runtime-audit.mjs <advisory directory> <SARIF output>",
  );
}

const version = readFileSync(versionFile, "utf8").trim();
if (!semver.valid(version)) {
  throw new Error(`${versionFile} must contain an exact Node.js version`);
}

// Read the individual records because the feed's aggregate index can lag behind.
const files = readdirSync(advisoryDirectory).filter((name) =>
  /^\d+\.json$/.test(name),
);
if (!files.length) {
  throw new Error(`No Node.js core advisories found in ${advisoryDirectory}`);
}

const findings = new Map();
for (const file of files.sort()) {
  const { cve, description, vulnerable, patched, severity } = JSON.parse(
    readFileSync(join(advisoryDirectory, file), "utf8"),
  );
  if (
    !Array.isArray(cve) ||
    !cve.every((id) => typeof id === "string" && /^CVE-\d{4}-\d+$/.test(id)) ||
    !vulnerable?.trim() ||
    !semver.validRange(vulnerable, options) ||
    typeof patched !== "string" ||
    !semver.validRange(patched, options)
  ) {
    throw new Error(`Invalid Node.js advisory: ${file}`);
  }
  if (
    !semver.satisfies(version, vulnerable, options) ||
    (patched.trim() && semver.satisfies(version, patched, options))
  ) {
    continue;
  }

  const advisoryUrl = `https://github.com/nodejs/security-wg/blob/main/vuln/core/${file}`;
  const ids = cve.length ? cve : [`NSWG-COR-${file.slice(0, -5)}`];
  for (const id of ids) {
    findings.set(id, {
      id,
      title: description?.trim() || id,
      severity,
      patched,
      advisoryUrl,
    });
  }
}

const alerts = [...findings.values()];
const report = {
  $schema: "https://json.schemastore.org/sarif-2.1.0.json",
  version: "2.1.0",
  runs: [
    {
      tool: {
        driver: {
          name: "Node.js runtime audit",
          informationUri:
            "https://github.com/nodejs/security-wg/tree/main/vuln/core",
          rules: alerts.map(({ id, title, severity, advisoryUrl }) => {
            const score = severityScores.get(severity);
            return {
              id,
              shortDescription: { text: title },
              helpUri: advisoryUrl,
              properties: {
                precision: "high",
                tags: ["security"],
                ...(score && { "security-severity": score }),
              },
            };
          }),
        },
      },
      results: alerts.map(({ id, title, patched }, ruleIndex) => ({
        ruleId: id,
        ruleIndex,
        partialFingerprints: {
          primaryLocationLineHash: `${createHash("sha256").update(`${versionFile}:${id}`).digest("hex").slice(0, 16)}:1`,
        },
        message: {
          text: `Node.js ${version} is affected by ${id} (${title}). ${patched.trim() ? `Patched ranges: ${patched.trim()}.` : "The advisory lists no patched range."}`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: versionFile },
              region: { startLine: 1 },
            },
          },
        ],
      })),
    },
  ],
};

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
log(
  `Node.js ${version}: ${alerts.length} findings across ${files.length} advisory records.`,
);
