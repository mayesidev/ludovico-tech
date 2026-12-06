export const overrideD1ForTest = (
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
