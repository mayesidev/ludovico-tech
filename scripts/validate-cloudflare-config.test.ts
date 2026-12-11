import { bindings, type ConfigContext, type WorkerConfig } from "cf/config";
import { describe, expect, it } from "vitest";

import cloudflareConfig from "../cloudflare.config";
import { deploymentTarget } from "./release-gates";
import { validateCloudflareConfig } from "./validate-cloudflare-config-lib";

const deploymentTargets = [
  {
    target: "staging",
    mode: "staging",
    sentinel: "22222222-2222-2222-2222-222222222222",
  },
  {
    target: "production",
    mode: "prod",
    sentinel: "11111111-1111-1111-1111-111111111111",
  },
  {
    target: "production-family-bonding",
    mode: "production-family-bonding",
    sentinel: "33333333-3333-3333-3333-333333333333",
  },
] as const;

function withWorker(
  mode: ConfigContext["mode"],
  edit: (worker: WorkerConfig) => void,
) {
  return (context: ConfigContext) => {
    const { worker } = cloudflareConfig(context);
    if (context.mode !== mode) return { worker };

    const edited: WorkerConfig = { ...worker };
    edit(edited);
    return { worker: edited };
  };
}

describe("Cloudflare environment isolation validation", () => {
  it("accepts the repository configuration for all deployment targets", () => {
    expect(() => validateCloudflareConfig(cloudflareConfig)).not.toThrow();
  });

  it.each([undefined, "production"])(
    "keeps the default Worker detached from live resources in mode %s",
    (mode) => {
      const config = withWorker(mode, (worker) => {
        worker.env = {
          ...worker.env,
          DB: bindings.d1({ name: "live-database" }),
        };
      });

      expect(() => validateCloudflareConfig(config)).toThrow(
        "The default Worker must have only the ASSETS binding and no domains or triggers",
      );
    },
  );

  it("rejects a Worker name that could deploy to the wrong script", () => {
    const config = withWorker("staging", (worker) => {
      worker.name = "ludovico-tech-production";
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "Worker name must be ludovico-tech-staging",
    );
  });

  it("requires workers.dev exposure to be disabled", () => {
    const config = withWorker("prod", (worker) => {
      worker.workersDev = true;
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "ludovico-tech-production workers.dev exposure must be disabled",
    );
  });

  it("requires preview URLs to be explicitly disabled", () => {
    const config = withWorker("staging", (worker) => {
      delete worker.previewUrls;
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "ludovico-tech-staging preview URLs must be explicitly disabled",
    );
  });

  it("rejects a custom domain that belongs to another environment", () => {
    const config = withWorker("staging", (worker) => {
      worker.domains = ["ludovicotech.com"];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging custom domain is incorrect",
    );
  });

  it("rejects preview exposure on a custom domain", () => {
    const config = withWorker("staging", (worker) => {
      worker.domains = [
        {
          hostname: "staging.ludovicotech.com",
          production: true,
          previews: true,
        },
      ];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging custom domain is incorrect",
    );
  });

  it.each(deploymentTargets)(
    "requires the bounded TMDB refresh schedule in $target",
    ({ mode, target }) => {
      const config = withWorker(mode, (worker) => {
        worker.triggers = [];
      });

      expect(() => validateCloudflareConfig(config)).toThrow(
        `${target} TMDB refresh schedule is incorrect`,
      );
    },
  );

  it("keeps the Family Bonding target in the production runtime security class", () => {
    const config = withWorker("production-family-bonding", (worker) => {
      worker.env = {
        ...worker.env,
        APP_ENV: bindings.text("production-family-bonding"),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "production-family-bonding runtime variables are not fail-closed",
    );
  });

  it("requires Google auth for public deployments", () => {
    const config = withWorker("prod", (worker) => {
      worker.env = { ...worker.env, AUTH_MODE: bindings.text("development") };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "production runtime variables are not fail-closed",
    );
  });

  it("rejects a D1 database shared by staging and production", () => {
    const { worker } = cloudflareConfig({ mode: "prod", isPreview: false });
    if (!("DB" in worker.env) || !worker.env.DB.id) {
      throw new Error("Test fixture is missing the production D1 ID");
    }
    const productionDatabaseId = worker.env.DB.id.toUpperCase();
    const config = withWorker("staging", (staging) => {
      staging.env = {
        ...staging.env,
        DB: bindings.d1({
          name: staging.name,
          id: productionDatabaseId,
        }),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "D1 database ID does not match staging",
    );
  });

  it("rejects a staging/production swap even though all IDs remain distinct", () => {
    const swapped = (context: ConfigContext) => {
      const { worker } = cloudflareConfig(context);
      if (context.mode !== "staging" && context.mode !== "prod")
        return { worker };
      const other = context.mode === "staging" ? "production" : "staging";
      const DB = bindings.d1({
        name: worker.name,
        id: deploymentTarget(other).databaseId,
      });
      return { worker: { ...worker, env: { ...worker.env, DB } } };
    };

    expect(() => validateCloudflareConfig(swapped)).toThrow(
      "D1 database ID does not match staging",
    );
  });

  it("requires a UUID for each hosted database", () => {
    const config = withWorker("staging", (worker) => {
      worker.env = {
        ...worker.env,
        DB: bindings.d1({ name: worker.name, id: "wrong-id" }),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging D1 ID must be a UUID",
    );
  });

  it("requires development to use the dedicated local database ID", () => {
    const config = withWorker("dev", (worker) => {
      worker.env = {
        ...worker.env,
        DB: bindings.d1({
          name: worker.name,
          id: "00000000-0000-0000-0000-000000000000",
        }),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "Development must use the inert local-only D1 ID",
    );
  });

  it("rejects secret-like values declared as public Worker variables", () => {
    const config = withWorker("dev", (worker) => {
      worker.env = {
        ...worker.env,
        GOOGLE_CLIENT_SECRET: bindings.json({ value: "example" }),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "development contains secret-like values in public vars",
    );
  });

  it("requires the complete deployed secret allowlist", () => {
    const config = withWorker("prod", (worker) => {
      worker.env = { ...worker.env, GOOGLE_CLIENT_SECRET: false };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "production secret allowlist is incorrect",
    );
  });

  it.each(deploymentTargets)(
    "rejects an unresolved $target database sentinel during ordinary validation",
    ({ mode, sentinel, target }) => {
      const config = withWorker(mode, (worker) => {
        worker.env = {
          ...worker.env,
          DB: bindings.d1({ name: worker.name, id: sentinel }),
        };
      });
      expect(() => validateCloudflareConfig(config)).toThrow(
        `D1 database ID does not match ${target}`,
      );
    },
  );
});
