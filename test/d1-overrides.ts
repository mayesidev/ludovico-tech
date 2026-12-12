import type { AppEnv } from "../src/worker/env";

export const withD1Overrides = (
  database: D1Database,
  overrides: Partial<Pick<D1Database, "batch" | "prepare">>,
) =>
  new Proxy(database, {
    get(target, property): unknown {
      if (Object.hasOwn(overrides, property)) {
        return Reflect.get(overrides, property);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

export const pauseNextBatch = (bindings: AppEnv["Bindings"]) => {
  const entered = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  let paused = false;
  const DB = withD1Overrides(bindings.DB, {
    batch: async <T>(statements: D1PreparedStatement[]) => {
      if (!paused) {
        paused = true;
        entered.resolve(undefined);
        await released.promise;
      }
      return bindings.DB.batch<T>(statements);
    },
  });
  return {
    bindings: { ...bindings, DB },
    entered: entered.promise,
    release: () => {
      released.resolve(undefined);
    },
  };
};
