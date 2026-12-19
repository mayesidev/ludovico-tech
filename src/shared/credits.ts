export const isCreditsDescription = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    (paragraph) => typeof paragraph === "string" && paragraph.trim().length > 0,
  );
