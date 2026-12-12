import { DatabaseSync } from "node:sqlite";

// Preload in the standalone CLI subprocess. Only the expected D1 request can reach SQLite.
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  if (
    request.url !== process.env.TEST_D1_URL ||
    request.method !== "POST" ||
    request.headers.get("authorization") !== "Bearer test-token"
  )
    throw new Error("Unexpected request");
  const { sql } = await request.json<{ sql: string }>();
  using database = new DatabaseSync("catalog.sqlite");
  const results = database.prepare(sql).all();
  return Response.json({ success: true, result: [{ success: true, results }] });
};
