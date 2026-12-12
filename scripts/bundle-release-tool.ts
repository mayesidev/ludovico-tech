import { join } from "node:path";
import { build } from "vite";

// Bundle the operator command and its validation library for a standalone Node install.
await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  root: join(import.meta.dirname, ".."),
  ssr: { noExternal: ["zod"] },
  build: {
    ssr: join(import.meta.dirname, "release-worker.ts"),
    target: "node26",
    outDir: process.argv[2],
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: "deploy-worker.mjs" } },
  },
});
