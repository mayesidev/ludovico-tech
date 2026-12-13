import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { localDatabaseId } from "../../cloudflare.config";

const legacyDatabaseId = "ludovico-tech-development-local";
const d1Directory = "v3/d1/miniflare-D1DatabaseObject";
const cf = fileURLToPath(
  new URL("bin/cf", import.meta.resolve("cf/package.json")),
);

function databaseFilename(id: string, probeDirectory: string) {
  // Let Miniflare resolve the ID in fresh state so other databases in the
  // source directory cannot be mistaken for the development database.
  execFileSync(process.execPath, [
    cf,
    "d1",
    "raw",
    id,
    "--local",
    "--persist-to",
    probeDirectory,
    "--sql",
    "SELECT 1",
  ]);
  const [filename, ...others] = readdirSync(
    join(probeDirectory, d1Directory),
  ).filter((entry) => /^[a-f0-9]{64}\.sqlite$/.test(entry));
  if (!filename || others.length) {
    throw new Error(`Could not resolve the SQLite filename for ${id}`);
  }
  return filename;
}

export async function migrateLocalD1(
  sourceState: string,
  destinationState: string,
) {
  const probe = mkdtempSync(join(tmpdir(), "ludovico-d1-migration-"));
  try {
    const source = resolve(
      sourceState,
      d1Directory,
      databaseFilename(legacyDatabaseId, join(probe, "legacy")),
    );
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Legacy local D1 database file is missing: ${source}`);
    }

    const destination = resolve(
      destinationState,
      d1Directory,
      databaseFilename(localDatabaseId, join(probe, "new")),
    );
    if (
      ["", "-wal", "-shm", "-journal"].some((suffix) =>
        lstatSync(`${destination}${suffix}`, { throwIfNoEntry: false }),
      )
    ) {
      throw new Error(
        `Destination local D1 state already exists: ${destination}`,
      );
    }

    // SQLite can replay the WAL on a private copy without touching the source.
    const stagedSource = join(probe, "source.sqlite");
    copyFileSync(source, stagedSource);
    const wal = lstatSync(`${source}-wal`, { throwIfNoEntry: false });
    if (wal) {
      if (!wal.isFile())
        throw new Error(`Invalid SQLite WAL file: ${source}-wal`);
      copyFileSync(`${source}-wal`, `${stagedSource}-wal`);
    }

    mkdirSync(dirname(destination), { recursive: true });
    const staging = mkdtempSync(join(dirname(destination), ".migration-"));
    try {
      const snapshot = join(staging, "snapshot.sqlite");
      const database = new DatabaseSync(stagedSource, { readOnly: true });
      try {
        const result = database.prepare("PRAGMA quick_check").all();
        if (result.length !== 1 || result[0].quick_check !== "ok") {
          throw new Error(
            "Legacy local D1 database failed SQLite integrity checks",
          );
        }
        await backup(database, snapshot);
      } finally {
        database.close();
      }

      chmodSync(snapshot, 0o600);
      // Publish the complete backup atomically and fail if another process won.
      linkSync(snapshot, destination);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const main = async () => {
    const { values } = parseArgs({
      options: {
        "source-state": { type: "string", default: ".wrangler/state" },
        "destination-state": { type: "string", default: ".cloudflare/state" },
      },
    });
    await migrateLocalD1(values["source-state"], values["destination-state"]);
    console.log(
      `Copied legacy local D1 data to ${values["destination-state"]}`,
    );
  };
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
