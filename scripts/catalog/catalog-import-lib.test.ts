import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createCatalogDatabase } from "../../test/catalog-database";
import {
  buildCatalogImportPlan,
  parseCatalogCsv,
  renderSqlChunks,
} from "./catalog-import-lib";

const importedAt = "2026-08-25T12:00:00.000Z";
const fullHeader = readFileSync(
  "docs/catalog-import-template.csv",
  "utf8",
).trim();

describe("catalog import template", () => {
  it("accepts a title as the complete minimal row", () => {
    const parsed = parseCatalogCsv("title\nSynthetic Movie\n");

    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.movies).toEqual([
      {
        addedAt: null,
        addedByEmail: null,
        collection: null,
        collectionPosition: null,
        rating: null,
        title: "Synthetic Movie",
        tmdbId: null,
      },
    ]);

    expect(parsed.nowShowingTitle).toBeNull();
    const plan = buildCatalogImportPlan(
      parsed.movies,
      parsed.nowShowingTitle,
      importedAt,
    );
    expect(plan.counts).toEqual({
      collectionMemberships: 0,
      collections: 0,
      movies: 1,
      ratings: 0,
      tmdbLinks: 0,
    });
  });

  it("allows supported columns in any order and rejects unknown structure", () => {
    expect(
      parseCatalogCsv("tmdb_id,title\n42,Synthetic Movie\n").diagnostics,
    ).toEqual([]);
    expect(parseCatalogCsv("name\nSynthetic Movie\n").diagnostics).toEqual([
      { code: "TEMPLATE_UNKNOWN_COLUMN", row: 1, severity: "error" },
      { code: "TEMPLATE_MISSING_TITLE", row: 1, severity: "error" },
      { code: "INVALID_TITLE", row: 2, severity: "error" },
    ]);
    expect(
      parseCatalogCsv("title,title\nOne,Two\n").diagnostics,
    ).toContainEqual({
      code: "TEMPLATE_DUPLICATE_COLUMN",
      row: 1,
      severity: "error",
    });
  });

  it("rejects partial ratings and invalid optional values", () => {
    const parsed = parseCatalogCsv(
      `${fullHeader}\nMovie One,not-a-date,,4,,,,Saga,,not-an-id,\nMovie Two,,,,Phrase,,,,2,,\n`,
    );
    expect(parsed.diagnostics).toEqual([
      { code: "INVALID_ADDED_AT", row: 2, severity: "error" },
      { code: "INVALID_RATING", row: 2, severity: "error" },
      { code: "INVALID_TMDB_ID", row: 2, severity: "error" },
      { code: "INVALID_RATING", row: 3, severity: "error" },
      {
        code: "INVALID_COLLECTION_POSITION",
        row: 3,
        severity: "error",
      },
    ]);
  });

  it("rejects invalid or unpaired rating timestamps", () => {
    const parsed = parseCatalogCsv(
      "title,rating_score,rating_phrase,rating_recorded_at\nMovie One,4,Good,not-a-date\nMovie Two,,,2026-08-02T11:00:00.000Z\n",
    );
    expect(parsed.diagnostics).toEqual([
      { code: "INVALID_RATING_RECORDED_AT", row: 2, severity: "error" },
      { code: "INVALID_RATING_RECORDED_AT", row: 3, severity: "error" },
    ]);
  });

  it("rejects invalid or unpaired user emails without exposing values", () => {
    const parsed = parseCatalogCsv(
      "title,added_by_email,rating_by_email\nMovie One,not-an-email,\nMovie Two,,rater@example.test\n",
    );
    expect(parsed.diagnostics).toEqual([
      { code: "INVALID_ADDED_BY_EMAIL", row: 2, severity: "error" },
      { code: "INVALID_RATING_BY_EMAIL", row: 3, severity: "error" },
    ]);
  });

  it("keeps a known rating user without inventing the rating time", () => {
    const parsed = parseCatalogCsv(
      "title,rating_score,rating_phrase,rating_by_email\nMovie One,4,Good,rater@example.test\n",
    );
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.movies[0]?.rating).toEqual({
      phrase: "Good",
      recordedAt: null,
      recordedByEmail: "rater@example.test",
      score: 4,
    });
  });

  it("rejects invalid, multiple, or watched Now Showing selections", () => {
    expect(
      parseCatalogCsv("title,now_showing\nMovie One,yes\n").diagnostics,
    ).toEqual([{ code: "INVALID_NOW_SHOWING", row: 2, severity: "error" }]);

    expect(
      parseCatalogCsv(
        "title,rating_score,rating_phrase,now_showing\nMovie One,,,true\nMovie Two,4,Good,true\n",
      ).diagnostics,
    ).toEqual([
      { code: "MULTIPLE_NOW_SHOWING", row: 2, severity: "error" },
      { code: "MULTIPLE_NOW_SHOWING", row: 3, severity: "error" },
      { code: "WATCHED_NOW_SHOWING", row: 3, severity: "error" },
    ]);
  });

  it("accepts distinct Unicode and symbol collection identities", () => {
    const parsed = parseCatalogCsv(
      "title,collection,collection_position,now_showing\nOne,東宝,1,false\nTwo,松竹,1,false\nThree,🎬,1,true\nFour,☀️,1,false\nFive,☂️,1,false\n",
    );
    expect(parsed.diagnostics).toEqual([]);
    const plan = buildCatalogImportPlan(
      parsed.movies,
      parsed.nowShowingTitle,
      importedAt,
    );
    expect(plan.counts.collections).toBe(5);
    expect(plan.counts.collectionMemberships).toBe(5);
  });

  it("checks collection positions across equivalent accent/case names", () => {
    expect(
      parseCatalogCsv(
        "title,collection,collection_position\nOne,Café,1\nTwo,CAFE,1\n",
      ).diagnostics,
    ).toContainEqual({
      code: "DUPLICATE_COLLECTION_POSITION",
      row: 3,
      severity: "error",
    });
    const parsed = parseCatalogCsv(
      "title,collection,collection_position\nOne,Café,1\nTwo,CAFE,2\n",
    );
    expect(parsed.diagnostics).toEqual([]);
    expect(
      buildCatalogImportPlan(parsed.movies, null, importedAt).counts
        .collections,
    ).toBe(1);
  });

  it("retains the collection length limit", () => {
    expect(
      parseCatalogCsv(`title,collection\nOne,${"A".repeat(201)}\n`).diagnostics,
    ).toEqual([{ code: "INVALID_COLLECTION", row: 2, severity: "error" }]);
  });

  it("rejects ambiguous catalog and provider identities", () => {
    const parsed = parseCatalogCsv(
      `title,tmdb_id\nMovie One,42\nMovie Two,43\nMóvie One,42\n`,
    );
    expect(parsed.diagnostics).toEqual([
      { code: "DUPLICATE_TITLE", row: 4, severity: "error" },
      { code: "DUPLICATE_TMDB_ID", row: 4, severity: "error" },
    ]);
  });

  it("requires complete contiguous collection order when positions are used", () => {
    const partial = parseCatalogCsv(
      "title,collection,collection_position\nOne,Saga,1\nTwo,Saga,\n",
    );
    expect(partial.diagnostics).toEqual([
      { code: "COLLECTION_ORDER_INCOMPLETE", row: 2, severity: "error" },
      { code: "COLLECTION_ORDER_INCOMPLETE", row: 3, severity: "error" },
    ]);

    const duplicate = parseCatalogCsv(
      "title,collection,collection_position\nOne,Saga,1\nTwo,Saga,1\n",
    );
    expect(duplicate.diagnostics).toContainEqual({
      code: "DUPLICATE_COLLECTION_POSITION",
      row: 3,
      severity: "error",
    });
    expect(duplicate.diagnostics).toContainEqual({
      code: "COLLECTION_ORDER_INCOMPLETE",
      row: 2,
      severity: "error",
    });
  });
});

describe("catalog import SQL chunks", () => {
  it("enforces foreign keys across separately executed chunks", () => {
    const chunks = renderSqlChunks(
      [
        "CREATE TABLE parent (id INTEGER PRIMARY KEY);",
        "CREATE TABLE child (parent_id INTEGER REFERENCES parent(id));",
        "INSERT INTO child VALUES (1);",
      ],
      2,
    );
    expect(chunks).toHaveLength(2);
    const database = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    try {
      database.exec(chunks[0]);
      database.exec("PRAGMA foreign_keys = OFF");
      expect(() => database.exec(chunks[1])).toThrow(/FOREIGN KEY/);
    } finally {
      database.close();
    }
    expect(() => renderSqlChunks([], 0)).toThrow(
      "Chunk size must be a positive integer",
    );
  });

  it("batches hundreds of rows into bounded multi-row inserts", () => {
    const movies = Array.from({ length: 600 }, (_, index) => ({
      addedAt: null,
      addedByEmail: null,
      collection: "Synthetic Series",
      collectionPosition: index + 1,
      rating: {
        phrase: "Good",
        recordedAt: null,
        recordedByEmail: null,
        score: 4,
      },
      title: `Synthetic Movie ${String(index + 1).padStart(4, "0")}`,
      tmdbId: index + 1,
    }));

    const plan = buildCatalogImportPlan(movies, null, importedAt);
    const database = createCatalogDatabase();
    try {
      expect(renderSqlChunks(plan.statements)).toHaveLength(1);
      for (const statement of plan.statements) {
        expect(new TextEncoder().encode(statement).byteLength).toBeLessThan(
          100_000,
        );
        expect(database.prepare(statement).run().changes).toBeLessThanOrEqual(
          250,
        );
      }
      expect(
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM movies
        JOIN movie_tmdb_data ON movie_tmdb_data.movie_id = movies.id
        JOIN collection_memberships ON collection_memberships.movie_id = movies.id
        JOIN ratings ON ratings.movie_id = movies.id
        WHERE movie_tmdb_data.tmdb_id = collection_memberships.position`,
          )
          .get(),
      ).toEqual({ count: 600 });
    } finally {
      database.close();
    }
  });
});

describe("collection import capacity", () => {
  const csv = (count: number) =>
    "title,collection\n" +
    Array.from(
      { length: count },
      (_, index) => `Title ${index},${index % 2 ? "Café" : "Cafe"}`,
    ).join("\n");

  it("accepts 1,000 normalized collection members and rejects the next before planning writes", () => {
    const accepted = parseCatalogCsv(csv(1000));
    expect(accepted.diagnostics).toEqual([]);
    expect(
      buildCatalogImportPlan(accepted.movies, null, importedAt).counts
        .collectionMemberships,
    ).toBe(1000);
    const rejected = parseCatalogCsv(csv(1001));
    expect(rejected.diagnostics).toEqual([
      { code: "COLLECTION_TITLE_LIMIT_EXCEEDED", row: 1002, severity: "error" },
    ]);
    expect(() =>
      buildCatalogImportPlan(rejected.movies, null, importedAt),
    ).toThrow("1,000 titles");
  });

  it("does not restrict the total catalog or combine distinct Unicode collections", () => {
    const parsed = parseCatalogCsv(
      "title,collection\n" +
        Array.from(
          { length: 1002 },
          (_, index) => `Title ${index},${index % 2 ? "東京" : "大阪"}`,
        ).join("\n"),
    );
    expect(parsed.diagnostics).toEqual([]);
    expect(
      buildCatalogImportPlan(parsed.movies, null, importedAt).counts,
    ).toMatchObject({ movies: 1002, collections: 2 });
  });
});
