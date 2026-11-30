/**
 * What a fresh isolate asks the database. On a Worker every query is a round
 * trip to D1's primary, so a new isolate should learn the auth tables are up
 * to date from one row, a signed-in request should read its session in one
 * query, and the submissions table should cost nothing until it is missing.
 * Runs on real `node:sqlite` files: each `DatabaseSync` opened on the same
 * file stands for one isolate's binding.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createVestryAuth } from "../src/core/auth.js";
import { memoryMailer } from "../src/core/mail.js";
import { schemaFingerprint } from "../src/core/schema-version.js";
import { submissionStore } from "../src/core/submissions.js";

const dir = mkdtempSync(join(tmpdir(), "vestry-schema-"));
const opened: DatabaseSync[] = [];
/** A database on `file`, closed before the folder is removed. */
const open = (file: string) => {
  const db = new DatabaseSync(file);
  opened.push(db);
  return db;
};
afterAll(() => {
  for (const db of opened) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});
let files = 0;
const newFile = () => join(dir, `db-${++files}.sqlite`);

/** A database on `file` that records the SQL it is asked to run. */
function isolate(file: string) {
  const db = open(file);
  const queries: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    queries.push(sql);
    return prepare(sql);
  };
  return { db, queries };
}

function auth(db: DatabaseSync, tablePrefix = "site_") {
  return createVestryAuth({
    database: db,
    mailer: memoryMailer(),
    secret: "test-secret-test-secret-test-secret-1234",
    baseURL: "http://vestry.test",
    basePath: "/admin/api/auth",
    siteName: "Test Site",
    adminUrl: "http://vestry.test/admin",
    admins: ["owner@example.org"],
    dev: true,
    tablePrefix,
  });
}

const introspects = (queries: string[]) =>
  queries.some((q) => /sqlite_master|pragma_table_info/i.test(q));

describe("the auth schema's version", () => {
  it("lets a new isolate skip the migrator's check of every table", async () => {
    const file = newFile();
    const first = isolate(file);
    await auth(first.db).ensureMigrated();
    expect(introspects(first.queries)).toBe(true);
    const [row] = first.db
      .prepare(`SELECT name, version FROM "site_vestrySchema"`)
      .all() as { name: string; version: string }[];
    expect(row.name).toBe("auth");
    expect(row.version).toMatch(/^[0-9a-f]{64}$/);

    const second = isolate(file);
    const vestryAuth = auth(second.db);
    await vestryAuth.ensureMigrated();
    expect(second.queries).toEqual([
      `SELECT version FROM "site_vestrySchema" WHERE name = ?`,
    ]);

    // Nor does Better Auth read them again for its own check on the first
    // request.
    await vestryAuth.auth.api.getSession({
      headers: new Headers({ cookie: "vestry.session_token=unknown" }),
    });
    expect(introspects(second.queries)).toBe(false);
  });

  it("records no version while another isolate may still be migrating", async () => {
    const file = newFile();
    const { db } = isolate(file);
    // Another isolate creates the first table a moment before this one
    // does, and may yet die before it creates the rest.
    const prepare = db.prepare.bind(db);
    let raced = false;
    db.prepare = (sql: string) => {
      if (!raced && /^create table/i.test(sql)) {
        raced = true;
        throw new Error("table already exists");
      }
      return prepare(sql);
    };
    await auth(db).ensureMigrated();
    expect(raced).toBe(true);

    // So the next isolate checks in full, and creates what is missing.
    const next = isolate(file);
    await auth(next.db).ensureMigrated();
    expect(introspects(next.queries)).toBe(true);
    expect(next.queries.some((q) => /^create table/i.test(q))).toBe(true);
  });

  it("records no version when another run added the same column first", async () => {
    const file = newFile();
    await auth(isolate(file).db).ensureMigrated();
    const setup = open(file);
    setup.exec(`ALTER TABLE "site_user" DROP COLUMN "lastLoginAt"`);
    setup.exec(`DELETE FROM "site_vestrySchema"`);

    // Another run adds the column a moment before this one does.
    const { db } = isolate(file);
    const prepare = db.prepare.bind(db);
    let raced = false;
    db.prepare = (sql: string) => {
      if (!raced && /^alter table .* add column/i.test(sql)) {
        raced = true;
        throw new Error("duplicate column name: lastLoginAt");
      }
      return prepare(sql);
    };
    await auth(db).ensureMigrated();
    expect(raced).toBe(true);
    expect(setup.prepare(`SELECT name FROM "site_vestrySchema"`).all()).toEqual(
      [],
    );
  });

  it("checks in full again when the version is missing or differs", async () => {
    const file = newFile();
    await auth(isolate(file).db).ensureMigrated();
    const db = open(file);
    db.exec(`UPDATE "site_vestrySchema" SET version = 'older'`);

    const after = isolate(file);
    await auth(after.db).ensureMigrated();
    expect(introspects(after.queries)).toBe(true);
    const [{ version }] = db
      .prepare(`SELECT version FROM "site_vestrySchema"`)
      .all() as { version: string }[];
    expect(version).not.toBe("older");

    db.exec(`DELETE FROM "site_vestrySchema"`);
    const cleared = isolate(file);
    await auth(cleared.db).ensureMigrated();
    expect(introspects(cleared.queries)).toBe(true);
  });

  it("records no version while a column the schema doesn't know is required", async () => {
    // Every insert into such a table fails, and with Better Auth's own
    // check off nothing else would say so.
    const file = newFile();
    const { db } = isolate(file);
    await auth(db).ensureMigrated();
    const { sql } = db
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'site_verification'`,
      )
      .get() as { sql: string };
    db.exec(`DROP TABLE "site_verification"`);
    db.exec(sql.replace(/\)\s*$/, `, "extra" TEXT NOT NULL)`));
    db.exec(`DELETE FROM "site_vestrySchema"`);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await auth(isolate(file).db).ensureMigrated();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/extra/));
    } finally {
      warn.mockRestore();
    }
    expect(db.prepare(`SELECT * FROM "site_vestrySchema"`).all()).toEqual([]);
  });

  it("is kept per table prefix", async () => {
    const file = newFile();
    await auth(isolate(file).db, "a_").ensureMigrated();
    const b = isolate(file);
    await auth(b.db, "b_").ensureMigrated();
    // Site A's tables being current says nothing about site B's.
    expect(introspects(b.queries)).toBe(true);
    const tables = (
      b.db
        .prepare(
          `SELECT name FROM sqlite_master WHERE name LIKE '%vestrySchema'`,
        )
        .all() as { name: string }[]
    )
      .map((t) => t.name)
      .sort();
    expect(tables).toEqual(["a_vestrySchema", "b_vestrySchema"]);
  });

  it("doesn't keep sign-ins waiting on a check that never settles", async () => {
    // On a Worker, a check whose request was cancelled never settles. Here
    // the first check's hashing of the schema never does.
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { db } = isolate(newFile());
      const vestryAuth = auth(db);
      void vestryAuth.ensureMigrated();
      await vi.advanceTimersByTimeAsync(1_000);
      // Joins the first check for as long as it is young, then checks itself.
      const joined = vestryAuth.ensureMigrated();
      await vi.advanceTimersByTimeAsync(9_000);
      await joined;
      expect(db.prepare(`SELECT name FROM "site_vestrySchema"`).all()).toEqual([
        { name: "auth" },
      ]);
      // The finished check stands for the isolate from then on.
      await vestryAuth.ensureMigrated();
      expect(digest).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      digest.mockRestore();
    }
  });

  it("fingerprints a schema by its contents", async () => {
    expect(await schemaFingerprint({ a: 1 })).toBe(
      await schemaFingerprint({ a: 1 }),
    );
    expect(await schemaFingerprint({ a: 1 })).not.toBe(
      await schemaFingerprint({ a: 2 }),
    );
  });
});

describe("a signed-in request", () => {
  it("reads its session and user in one query", async () => {
    const { db, queries } = isolate(newFile());
    const vestryAuth = auth(db);
    await vestryAuth.ensureMigrated();
    await vestryAuth.ensureConfigAdmins();
    const { internalAdapter } = await vestryAuth.auth.$context;
    const [{ id }] = db.prepare(`SELECT id FROM "site_user"`).all() as {
      id: string;
    }[];
    const { token } = await internalAdapter.createSession(id);

    queries.length = 0;
    const found = await internalAdapter.findSession(token);
    expect(found?.user.email).toBe("owner@example.org");
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/site_session/);
    expect(queries[0]).toMatch(/site_user/);
  });
});

describe("the submissions table", () => {
  it("is created when a query finds it missing, then just used", async () => {
    const file = newFile();
    const first = isolate(file);
    await submissionStore(first.db, "site_").save("contact", { name: "Ann" });
    expect(first.queries.filter((q) => q.startsWith("CREATE"))).toHaveLength(2);

    const second = isolate(file);
    const store = submissionStore(second.db, "site_");
    await store.save("contact", { name: "Bob" });
    const { submissions } = await store.list("contact");
    expect(submissions.map((s) => s.data.name).sort()).toEqual(["Ann", "Bob"]);
    // A new isolate goes straight to work: no CREATE statements.
    expect(second.queries.map((q) => q.split(" ")[0])).toEqual([
      "INSERT",
      "SELECT",
    ]);
  });

  it("is created for a read too", async () => {
    const { db } = isolate(newFile());
    const store = submissionStore(db, "site_");
    expect(await store.list("contact")).toEqual({
      submissions: [],
      more: false,
    });
    expect(await store.get("contact", "nope")).toBeNull();
  });
});
