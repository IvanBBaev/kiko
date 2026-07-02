// The schema lives in two places — the drizzle definitions in schema.ts and the
// bootstrap DDL (+ ensureColumn migrations) in client.ts. Until they collapse
// into one source (drizzle-kit migrations, see TODO/backlog), this guards the
// drift: every drizzle column must exist in the actually-created table, and
// vice versa, so a column added to one place but not the other fails CI. Beyond
// the column-name set, it also checks per-column TYPE / NULLABILITY / default
// presence and the set of declared indexes — a mismatch in any of those is the
// same class of two-sources-of-truth drift and must fail too.
process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getTableName, type Table } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

const { sqlite } = await import('./client.js');
const schema = await import('./schema.js');

const tables: Table[] = [
  schema.newsItems,
  schema.posts,
  schema.runs,
  schema.feedValidators,
  schema.postEvents,
  schema.sources,
];

/** One row of SQLite's PRAGMA table_info output. */
interface PragmaColumn {
  name: string;
  type: string;
  notnull: number; // 0 | 1
  dflt_value: string | null;
  pk: number; // 0 = not part of PK, >0 = 1-based position in the PK
}

/** One row of SQLite's PRAGMA index_list output. */
interface PragmaIndex {
  name: string;
  origin: string; // 'c' = CREATE INDEX, 'u'/'pk' = auto from a UNIQUE/PK constraint
}

describe('schema.ts <-> bootstrap DDL drift', () => {
  for (const table of tables) {
    const name = getTableName(table);
    const config = getTableConfig(table);

    it(`${name}: drizzle columns and the live table match exactly`, () => {
      const drizzleColumns = config.columns;
      const pragmaColumns = sqlite.prepare(`PRAGMA table_info(${name})`).all() as PragmaColumn[];

      // (1) Column-NAME set equivalence, both directions (the original guard).
      const expected = new Set(drizzleColumns.map((c) => c.name));
      const actual = new Set(pragmaColumns.map((r) => r.name));
      const missingInDb = [...expected].filter((c) => !actual.has(c));
      const missingInSchema = [...actual].filter((c) => !expected.has(c));
      assert.deepEqual(missingInDb, [], `in schema.ts but not created by the DDL: ${missingInDb.join(', ')}`);
      assert.deepEqual(missingInSchema, [], `in the DDL but not in schema.ts: ${missingInSchema.join(', ')}`);

      // (2) Per-column attributes for every column present in both definitions.
      const pragmaByName = new Map(pragmaColumns.map((r) => [r.name, r]));
      for (const col of drizzleColumns) {
        const live = pragmaByName.get(col.name);
        if (!live) continue; // already reported by the name-set check above

        // Type: compare case-insensitively (drizzle emits e.g. `INTEGER`,
        // PRAGMA may report `integer`; the affinity string is otherwise equal).
        assert.equal(
          col.getSQLType().toLowerCase(),
          live.type.toLowerCase(),
          `${name}.${col.name}: type drift — schema=${col.getSQLType()} db=${live.type}`,
        );

        // Nullability: drizzle `notNull` (boolean) vs PRAGMA `notnull` (0/1).
        // SQLite reports notnull = 0 for an INTEGER PRIMARY KEY (it is a rowid
        // alias) even though it can never be null, so skip the PK column to avoid
        // a false positive. Identify the PK from either side.
        const isPrimaryKey = col.primary || live.pk > 0;
        if (!isPrimaryKey) {
          assert.equal(
            col.notNull,
            live.notnull === 1,
            `${name}.${col.name}: nullability drift — schema.notNull=${col.notNull} db.notnull=${live.notnull}`,
          );
        }

        // Default: compare EXISTENCE only, not the literal value. Drizzle and
        // PRAGMA differ in how they quote/represent a default (e.g. `'new'` vs
        // `new`, `0` vs `0`), so exact value matching would be brittle — only
        // "both declare a default or neither does" is a meaningful invariant.
        // Skip the PK column: for `integer('id').primaryKey({autoIncrement})`
        // drizzle reports hasDefault=true (the rowid supplies the value), but
        // PRAGMA reports dflt_value=null (no explicit DEFAULT clause) — the same
        // rowid-alias quirk as the notnull skip above, not real drift.
        if (!isPrimaryKey) {
          const dbHasDefault = live.dflt_value !== null;
          assert.equal(
            col.hasDefault,
            dbHasDefault,
            `${name}.${col.name}: default-presence drift — schema.hasDefault=${col.hasDefault} db=${dbHasDefault}`,
          );
        }
      }

      // (3) Index-name set equivalence. Exclude SQLite's auto-created indexes
      // (names starting with `sqlite_autoindex_`): those back inline UNIQUE /
      // PRIMARY KEY column constraints, which drizzle models as constraints, not
      // as entries in `getTableConfig().indexes` — so they are legitimately
      // absent from the drizzle side and must not be compared.
      const drizzleIndexes = new Set(config.indexes.map((i) => i.config.name));
      const liveIndexes = new Set(
        (sqlite.prepare(`PRAGMA index_list(${name})`).all() as PragmaIndex[])
          .map((r) => r.name)
          .filter((n) => !n.startsWith('sqlite_autoindex_')),
      );
      const missingIndexesInDb = [...drizzleIndexes].filter((i) => !liveIndexes.has(i));
      const missingIndexesInSchema = [...liveIndexes].filter((i) => !drizzleIndexes.has(i));
      assert.deepEqual(
        missingIndexesInDb,
        [],
        `index in schema.ts but not created by the DDL: ${missingIndexesInDb.join(', ')}`,
      );
      assert.deepEqual(
        missingIndexesInSchema,
        [],
        `index in the DDL but not in schema.ts: ${missingIndexesInSchema.join(', ')}`,
      );
    });
  }
});
