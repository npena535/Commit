// Tests only: Node's built-in SQLite behind the same small interface as expo-sqlite, so the app's
// real SQL and migrations run in Jest. Loaded with process.getBuiltinModule to bypass Jest's resolver.
import type { Db } from '@/db/repository';

interface Statement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

type SqliteModule = { DatabaseSync: new (path: string) => DatabaseSync };

export function openTestDb(): Db & { close(): void } {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const sqlite = getBuiltin?.('node:sqlite') as SqliteModule | undefined;
  if (!sqlite) throw new Error('These tests need Node 22.5 or newer (node:sqlite).');
  const db = new sqlite.DatabaseSync(':memory:');
  // Rows come back as null-prototype objects; copy them so Jest's equality checks behave.
  const plain = <T>(row: unknown) => (row ? ({ ...(row as object) } as T) : null);
  let depth = 0;
  return {
    async execAsync(source) {
      db.exec(source);
    },
    async runAsync(source, params) {
      return db.prepare(source).run(...params);
    },
    async getAllAsync<T>(source: string, params: (string | number | null)[]) {
      return db.prepare(source).all(...params).map((row) => plain<T>(row) as T);
    },
    async getFirstAsync<T>(source: string, params: (string | number | null)[]) {
      return plain<T>(db.prepare(source).get(...params));
    },
    async withTransactionAsync(task) {
      // expo-sqlite does not nest transactions either; keep the same rule so tests catch it.
      if (depth > 0) throw new Error('Nested transaction');
      depth += 1;
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close: () => db.close(),
  };
}
