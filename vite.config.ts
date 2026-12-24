import { cloudflare } from "@cloudflare/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { bindings } from "cf/config";
import { defineConfig } from "vite";
import { creditsDescription } from "./e2e/credits";

export default defineConfig(() => {
  const e2eStateDirectory = process.env.E2E_STATE_DIR;

  return {
    plugins: [
      react(),
      babel({
        include: /[/\\]src[/\\]client[/\\].*\.[tj]sx?$/,
        presets: [reactCompilerPreset()],
      }),
      tailwindcss(),
      cloudflare({
        config: e2eStateDirectory
          ? (config) => {
              if (!config.worker)
                throw new Error("Missing E2E Worker configuration");
              const env = { ...config.worker.env };
              delete env.TMDB_READ_ACCESS_TOKEN;
              return {
                ...config,
                worker: {
                  ...config.worker,
                  env: {
                    ...env,
                    CREDITS_DESCRIPTION: bindings.json(creditsDescription),
                    E2E_NETWORK_DISABLED: bindings.secret(),
                  },
                },
              };
            }
          : undefined,
        inspectorPort: e2eStateDirectory || process.env.CI ? false : undefined,
        persistState: e2eStateDirectory ? { path: e2eStateDirectory } : true,
        remoteBindings: false,
        types: { includeRuntime: false },
      }),
    ],
    server: {
      port: 5173,
    },
  };
});
