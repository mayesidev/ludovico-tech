import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";

const root = join(import.meta.dirname, "../..");
const nodeVersion = readFileSync(join(root, ".node-version"), "utf8").trim();

// Bundle the operator command and its validation library for a standalone Node install.
await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  root,
  ssr: { noExternal: ["zod"] },
  build: {
    ssr: join(import.meta.dirname, "release-worker.ts"),
    target: `node${nodeVersion}`,
    outDir: process.argv[2],
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: "deploy-worker.mjs" } },
  },
});
