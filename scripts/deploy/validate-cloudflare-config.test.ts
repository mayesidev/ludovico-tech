import { bindings, triggers, type WorkerConfig } from "cf/config";
import { describe, expect, it } from "vitest";

import cloudflareConfig from "../../cloudflare.config";
import { deploymentWorkers } from "../../test/deployment-workers";
import { validateDefaultWorker } from "./deploy-worker";
import { managedWorker, type DeploymentTarget } from "./managed-config";
import { targetNames } from "./managed-targets";
import { validateCloudflareConfig } from "./validate-cloudflare-config-lib";

type Environment = "development" | DeploymentTarget;

function withWorker(target: Environment, edit: (worker: WorkerConfig) => void) {
  return (environment: Environment) => {
    const worker: WorkerConfig = managedWorker(environment);
    if (environment === target) edit(worker);
    return worker;
  };
}

describe("Cloudflare environment isolation validation", () => {
  it("keeps the development database local with its inert UUID", () => {
    expect(validateCloudflareConfig().get("development")).toEqual({
      id: "00000000-0000-4000-8000-000000000001",
      local: true,
    });
  });

  it.each([undefined, "production"])(
    "keeps the default Worker detached from live resources in mode %s",
    (mode) => {
      const { worker } = cloudflareConfig({ mode, isPreview: false });
      const config = {
        ...worker,
        env: {
          ...worker.env,
          DB: bindings.d1({ name: "live-database" }),
        },
      };

      expect(() => validateDefaultWorker(config)).toThrow(
        "The default Worker must have only the ASSETS binding and no domains or triggers",
      );
    },
  );

  it("rejects a Worker name that could deploy to the wrong script", () => {
    const config = withWorker("staging", (worker) => {
      worker.name = deploymentWorkers.production.worker;
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      `Worker name must be ${deploymentWorkers.staging.worker}`,
    );
  });

  it("requires workers.dev exposure to be disabled", () => {
    const config = withWorker("production", (worker) => {
      worker.workersDev = true;
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      `${deploymentWorkers.production.worker} workers.dev exposure must be disabled`,
    );
  });

  it("requires preview URLs to be explicitly disabled", () => {
    const config = withWorker("staging", (worker) => {
      delete worker.previewUrls;
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      `${deploymentWorkers.staging.worker} preview URLs must be explicitly disabled`,
    );
  });

  it("rejects a custom domain that belongs to another environment", () => {
    const config = withWorker("staging", (worker) => {
      worker.domains = [deploymentWorkers.production.domain];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging custom domain is incorrect",
    );
  });

  it("rejects preview exposure on a custom domain", () => {
    const config = withWorker("staging", (worker) => {
      worker.domains = [
        {
          hostname: deploymentWorkers.staging.domain,
          production: true,
          previews: true,
        },
      ];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging custom domain is incorrect",
    );
  });

  it.each(targetNames)("requires a TMDB refresh trigger in %s", (target) => {
    const config = withWorker(target, (worker) => {
      worker.triggers = [];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      `${target} TMDB refresh schedule is incorrect`,
    );
  });

  it("rejects a refresh trigger that runs every minute instead of every 15 minutes", () => {
    const config = withWorker("staging", (worker) => {
      worker.triggers = [triggers.scheduled({ schedule: "* * * * *" })];
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging TMDB refresh schedule is incorrect",
    );
  });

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
    const config = withWorker("production", (worker) => {
      worker.env = { ...worker.env, AUTH_MODE: bindings.text("development") };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "production runtime variables are not fail-closed",
    );
  });

  it("rejects a staging/production swap even though all IDs remain distinct", () => {
    const swapped = (target: Environment) => {
      const worker = managedWorker(target);
      if (target !== "staging" && target !== "production") return worker;
      const other = target === "staging" ? "production" : "staging";
      const DB = bindings.d1({
        name: deploymentWorkers[target].databaseName,
        id: deploymentWorkers[other].databaseId,
      });
      return { ...worker, env: { ...worker.env, DB } };
    };

    expect(() => validateCloudflareConfig(swapped)).toThrow(
      /D1 database ID does not match (staging|production)/,
    );
  });

  it("requires a UUID for each hosted database", () => {
    const config = withWorker("staging", (worker) => {
      worker.env = {
        ...worker.env,
        DB: bindings.d1({
          name: deploymentWorkers.staging.databaseName,
          id: "wrong-id",
        }),
      };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "staging D1 ID must be a UUID",
    );
  });

  it("requires development to use the dedicated local database ID", () => {
    const config = withWorker("development", (worker) => {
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
    const config = withWorker("development", (worker) => {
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
    const config = withWorker("production", (worker) => {
      worker.env = { ...worker.env, GOOGLE_CLIENT_SECRET: false };
    });

    expect(() => validateCloudflareConfig(config)).toThrow(
      "production secret allowlist is incorrect",
    );
  });
});
