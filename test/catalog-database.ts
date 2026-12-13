import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export const createCatalogDatabase = (path = ":memory:") => {
  const database = new DatabaseSync(path);
  database.exec(
    "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  );
  const record = database.prepare(
    "INSERT INTO d1_migrations (name) VALUES (?)",
  );
  for (const name of readdirSync("migrations")
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    database.exec(readFileSync(`migrations/${name}`, "utf8"));
    record.run(name);
  }
  return database;
};
