import { bindings, defineConfig, type WorkerConfig } from "cf/config";

export const localDatabaseId = "00000000-0000-4000-8000-000000000001";

const worker = {
  compatibilityDate: "2026-08-03",
  entrypoint: "./src/worker/index.ts",
  workersDev: false,
  previewUrls: false,
  observability: { enabled: true },
  assets: {
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api/*"],
  },
} satisfies Omit<WorkerConfig, "name">;

export default defineConfig(({ mode }) => {
  if (mode === "dev") {
    return {
      worker: {
        ...worker,
        name: "ludovico-tech-development",
        env: {
          ASSETS: bindings.assets(),
          CF_VERSION_METADATA: bindings.versionMetadata(),
          TMDB_READ_ACCESS_TOKEN: bindings.secret(),
          APP_ENV: bindings.text("development"),
          AUTH_MODE: bindings.text("development"),
          DB: bindings.d1({
            name: "ludovico-tech-development",
            id: localDatabaseId,
          }),
        },
      },
    };
  }

  if (mode === "production" || mode === undefined) {
    return {
      worker: {
        ...worker,
        name: "ludovico-tech",
        env: { ASSETS: bindings.assets() },
      },
    };
  }

  throw new Error(`Unknown Cloudflare mode: ${mode}`);
});
