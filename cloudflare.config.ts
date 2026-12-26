import { bindings, defineConfig, type WorkerConfig } from "cf/config";
import {
  defaultWorkerName,
  developmentEnvironment,
  developmentTarget,
  productionMode,
} from "./scripts/deploy/worker-defaults.ts";

export const localDatabaseId = developmentTarget.databaseId;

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
  if (mode === developmentTarget.mode) {
    return {
      worker: {
        ...worker,
        name: developmentTarget.worker,
        env: {
          ASSETS: bindings.assets(),
          CF_VERSION_METADATA: bindings.versionMetadata(),
          TMDB_READ_ACCESS_TOKEN: bindings.secret(),
          APP_ENV: bindings.text(developmentEnvironment),
          AUTH_MODE: bindings.text(developmentEnvironment),
          DB: bindings.d1({
            name: developmentTarget.databaseName,
            id: localDatabaseId,
          }),
        },
      },
    };
  }

  if (mode === productionMode || mode === undefined) {
    return {
      worker: {
        ...worker,
        name: defaultWorkerName,
        env: { ASSETS: bindings.assets() },
      },
    };
  }

  throw new Error(`Unknown Cloudflare mode: ${mode}`);
});
