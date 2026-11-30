/**
 * Sign-in and users, on Better Auth. Editors sign in with a one-time code
 * emailed to them (the email OTP plugin); admins manage users through the
 * admin plugin. Vestry adds: config-listed bootstrap admins, invitations,
 * and a `lastLoginAt` field.
 *
 * Storage is whatever Better Auth accepts: a Cloudflare D1 binding in
 * production, a `node:sqlite` database in development, the memory adapter
 * in tests. Tables are created on first use with Better Auth's migrator;
 * once they match, a schema version row (`schema-version.ts`) lets later
 * isolates skip the migrator's check of every table.
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { getSchema } from "better-auth/db";
import { admin, emailOTP } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/admin/access";
import type { Mailer } from "./mail.js";
import { isRole, type PublicUser, type Role } from "./roles.js";
import { schemaFingerprint, schemaVersions } from "./schema-version.js";
import { joinWhileYoung, type PendingLoad } from "./shared-load.js";
import { isSqlDatabase } from "./sql.js";
import { tablePrefixError } from "./table-prefix.js";

export type AuthDatabase = NonNullable<BetterAuthOptions["database"]>;

export interface VestryAuthOptions {
  database: AuthDatabase;
  mailer: Mailer;
  /** Signs cookies and hashes codes. Required outside development. */
  secret: string;
  /** Origin the panel is served from, e.g. `https://example.org`. */
  baseURL: string;
  /** Path Better Auth's routes are mounted at, e.g. `/admin/api/auth`. */
  basePath: string;
  /** Cookie path, so the session cookie only travels with control-panel requests. */
  cookiePath?: string;
  /** Name of the site, used in emails. */
  siteName: string;
  /** Absolute URL of the control panel, used in invitation emails. */
  adminUrl: string;
  /** Addresses that are always admins (from the config). */
  admins?: string[];
  /** Development: no rate limiting, cookies without `Secure`. */
  dev?: boolean;
  /** Create or update the tables on first use (Kysely-backed databases only). */
  migrate?: boolean;
  /** Prefix for the table names, so several sites can share one database. */
  tablePrefix?: string;
}

/** Vestry's two roles in Better Auth's access-control terms: admins manage users, editors don't. */
const ac = createAccessControl(defaultStatements);
const roles = {
  // Only what the Users page needs: no impersonation, bans or passwords.
  admin: ac.newRole({
    user: ["create", "list", "get", "update", "set-role", "delete"],
  }),
  editor: ac.newRole({ user: [] }),
};

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const CODE_TTL_SECONDS = 10 * 60;
const CODE_TTL_MINUTES = Math.round(CODE_TTL_SECONDS / 60);

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Whether a (normalized) string looks like an email address. */
export function isEmailAddress(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Display name fallback: the part before the `@`, title-cased a little. */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  const pretty = local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(" ");
  // Commit authors need a non-empty name; fall back to the address itself.
  return pretty || local || email;
}

/** The tables Better Auth (with Vestry's plugins) keeps. */
export const AUTH_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "rateLimit",
] as const;

export { tablePrefixError };

/**
 * Migrations run once per database and table prefix per isolate, whichever
 * origin asked first (the instances per origin share the database). A run
 * still in flight is joined only while it is young: on a Worker one whose
 * request was cancelled never settles, and would hold up every sign-in in
 * the isolate. Concurrent runs are safe (see `runAuthMigrations`).
 */
const migratedByDatabase = new WeakMap<object, Map<string, MigrationRun>>();

/** A migration check, `done` once it has succeeded. */
type MigrationRun = PendingLoad<void> & { done?: boolean };

export function createVestryAuth(opts: VestryAuthOptions) {
  const admins = (opts.admins ?? []).map(normalizeEmail);
  const isConfigAdmin = (email: string) =>
    admins.includes(normalizeEmail(email));

  const prefixError = tablePrefixError(opts.tablePrefix);
  if (prefixError) throw new Error(prefixError);
  const prefix = opts.tablePrefix ?? "";
  const modelName = (table: (typeof AUTH_TABLES)[number]) =>
    prefix ? { modelName: `${prefix}${table}` } : {};

  const auth = betterAuth({
    appName: opts.siteName,
    secret: opts.secret,
    baseURL: opts.baseURL,
    basePath: opts.basePath,
    database: opts.database,
    session: {
      ...modelName("session"),
      expiresIn: SESSION_TTL_SECONDS,
      updateAge: 60 * 60 * 24,
    },
    account: modelName("account"),
    verification: modelName("verification"),
    rateLimit: {
      ...modelName("rateLimit"),
      enabled: !opts.dev,
      storage: "database",
    },
    advanced: {
      cookiePrefix: "vestry",
      useSecureCookies: opts.baseURL.startsWith("https://"),
      database: {
        // Reads a session and its user in one query rather than two; every
        // signed-in request does it.
        joins: true,
        // `ensureMigrated` checks the tables, once per schema version where
        // it can record one. Better Auth's own check would read the layout
        // of every table in the database again, on each isolate's first
        // request. Without migrations the tables are the host's, so it stays.
        ...(opts.migrate === false ? {} : { validateSchema: false }),
      },
      defaultCookieAttributes: { path: opts.cookiePath ?? "/" },
      // Cloudflare puts the client address in cf-connecting-ip; the default
      // x-forwarded-for is absent or client-controlled there, which would
      // collapse the rate limiter into one shared bucket.
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
      },
    },
    user: {
      ...modelName("user"),
      additionalFields: {
        lastLoginAt: { type: "date", required: false, input: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          after: async (session, ctx) => {
            if (!ctx) return;
            if ((session as { impersonatedBy?: string | null }).impersonatedBy)
              return;
            await ctx.context.internalAdapter.updateUser(session.userId, {
              lastLoginAt: new Date(),
            });
          },
        },
      },
    },
    hooks: {
      // The first admin has nobody to invite them. Addresses listed in the
      // config are created on their first sign-in attempt, so the OTP plugin
      // (which refuses unknown addresses) finds them.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/email-otp/send-verification-otp") return;
        const email = normalizeEmail(String(ctx.body?.email ?? ""));
        // As on the Users page, an entry that isn't an address gets no
        // account: this runs before the endpoint refuses the address.
        if (!isConfigAdmin(email) || !isEmailAddress(email)) return;
        await ensureConfigAdmin(ctx.context.internalAdapter, email);
      }),
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: CODE_TTL_SECONDS,
        allowedAttempts: 5,
        // Encrypted with the secret, so a database dump alone can't be
        // brute-forced against a six-digit code.
        storeOTP: "encrypted",
        // Only existing users (and config admins, created above) may sign in.
        disableSignUp: true,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") return;
          await opts.mailer.send({
            to: email,
            ...loginCodeEmail(opts.siteName, otp),
          });
        },
      }),
      admin({
        ac,
        roles,
        defaultRole: "editor",
        adminRoles: ["admin"],
      }),
    ],
  });

  const ensureMigrated = (): Promise<void> => {
    if (opts.migrate === false) return Promise.resolve();
    const key = opts.database as object;
    let byPrefix = migratedByDatabase.get(key);
    if (!byPrefix) migratedByDatabase.set(key, (byPrefix = new Map()));
    const runs = byPrefix;
    const pending = runs.get(prefix);
    if (pending?.done) return pending.promise;
    if (pending)
      return joinWhileYoung(pending, () =>
        runs.get(prefix) === pending ? migrate(runs) : ensureMigrated(),
      );
    return migrate(runs);
  };

  /** Checks the tables, and creates or updates them if they need it. */
  const migrate = (runs: Map<string, MigrationRun>) => {
    const run: MigrationRun = {
      started: Date.now(),
      promise: (async () => {
        const versions = isSqlDatabase(opts.database)
          ? schemaVersions(opts.database, prefix)
          : null;
        const version = await schemaFingerprint(getSchema(auth.options));
        if (versions && (await versions.get("auth")) === version) return;
        const current = await runAuthMigrations(auth.options);
        // With changes left to make by hand, or another isolate's migration
        // still under way, every isolate keeps checking until the tables are
        // right.
        if (versions && current) await recordSchemaVersion(versions, version);
      })().then(
        () => {
          run.done = true;
        },
        (e: unknown) => {
          if (runs.get(prefix) === run) runs.delete(prefix);
          throw e;
        },
      ),
    };
    runs.set(prefix, run);
    return run.promise;
  };

  /** The `PublicUser` view of a Better Auth user record. */
  const toPublicUser = (user: {
    id: string;
    email: string;
    name: string;
    role?: string | null;
    emailVerified?: boolean;
    createdAt: Date | string;
    lastLoginAt?: Date | string | null;
  }): PublicUser => ({
    id: user.id,
    email: user.email,
    name: user.name,
    role: isRole(user.role) ? user.role : "editor",
    // Better Auth marks the address verified on the first successful code.
    status: user.emailVerified ? "active" : "invited",
    origin: isConfigAdmin(user.email) ? "config" : "invite",
    createdAt: toIso(user.createdAt),
    ...(user.lastLoginAt ? { lastLoginAt: toIso(user.lastLoginAt) } : {}),
  });

  const sendInvite = (by: { name: string }, user: PublicUser) =>
    opts.mailer.send({
      to: user.email,
      ...inviteEmail(opts.siteName, opts.adminUrl, by.name, user),
    });

  /**
   * Gives every config admin an account, as their first sign-in would, so
   * the Users page lists them (to rename or invite) before they sign in.
   * An entry that isn't an address (empty, or a typo without a domain) gets
   * none: nobody could sign in to it, and it couldn't be removed.
   */
  let configAdminsDone = false;
  const ensureConfigAdmins = async () => {
    // Once per isolate: Vestry never demotes or removes a config admin, so
    // the accounts stay as this left them. Only a finished run counts, and
    // a pending one isn't shared: on a Worker it belongs to the request
    // that started it, and if that request is cancelled it never settles
    // for the others. Concurrent runs are safe (see ensureConfigAdmin).
    if (configAdminsDone) return;
    const { internalAdapter } = await auth.$context;
    const emails = [...new Set(admins)].filter(isEmailAddress);
    await Promise.all(
      emails.map((email) => ensureConfigAdmin(internalAdapter, email)),
    );
    configAdminsDone = true;
  };

  /**
   * Better Auth's own reads, for routes that have already checked who is
   * asking: going through its admin endpoints would look the session up
   * again for each call.
   */
  const users = {
    async list(): Promise<PublicUser[]> {
      const { internalAdapter } = await auth.$context;
      const found = await internalAdapter.listUsers(1000, 0, {
        field: "name",
        direction: "asc",
      });
      return found.map(toPublicUser);
    },
    async get(id: string): Promise<PublicUser | null> {
      const { internalAdapter } = await auth.$context;
      const found = await internalAdapter.findUserById(id);
      return found ? toPublicUser(found) : null;
    },
    async adminCount(): Promise<number> {
      const { internalAdapter } = await auth.$context;
      return internalAdapter.countTotalUsers([
        { field: "role", value: "admin" },
      ]);
    },
  };

  return {
    auth,
    ensureMigrated,
    toPublicUser,
    isConfigAdmin,
    ensureConfigAdmins,
    users,
    sendInvite,
  };
}

export type VestryAuth = ReturnType<typeof createVestryAuth>;

/**
 * Runs Better Auth's migrations, and says whether the tables are now
 * current: not with changes left to make by hand (including columns the
 * schema doesn't know that inserts would still have to fill), nor when
 * another run (in another isolate, or one this isolate stopped waiting
 * for) was changing the same tables at the same moment, since it may still
 * have the rest to do (and may not live to).
 */
async function runAuthMigrations(options: BetterAuthOptions): Promise<boolean> {
  // Only loaded when the schema may need work.
  const { getMigrations } = await import("better-auth/db/migration");
  const { runMigrations, unsafeChanges, schemaProblems } = await getMigrations(
    options,
    { throwOnUnsafe: false },
  );
  // Better Auth's own check, which would report these, is off (see
  // `validateSchema`), so they are reported here and never recorded as
  // current.
  const manual = [...(unsafeChanges ?? []), ...(schemaProblems ?? [])];
  for (const change of manual) {
    console.warn(`[vestry] auth schema needs a manual migration: ${change}`);
  }
  try {
    await runMigrations();
  } catch (e) {
    // Another run created the same table or index, or added the same
    // column ("duplicate column name" in SQLite and D1), a moment earlier.
    const message = e instanceof Error ? e.message : String(e);
    if (!/already exists|duplicate column/i.test(message)) throw e;
    return false;
  }
  return !manual.length;
}

/**
 * Records the auth schema's version. Only a shortcut for later isolates, so
 * failing to write it leaves them to check in full rather than failing the
 * request whose migration succeeded.
 */
async function recordSchemaVersion(
  versions: ReturnType<typeof schemaVersions>,
  version: string,
): Promise<void> {
  try {
    await versions.set("auth", version);
  } catch (e) {
    console.warn("[vestry] could not record the auth schema's version", e);
  }
}

type InternalAdapter = Awaited<
  ReturnType<typeof betterAuth>["$context"]
>["internalAdapter"];

/** A config admin's account, created as an admin, or made one again. */
async function ensureConfigAdmin(adapter: InternalAdapter, email: string) {
  const existing = await adapter.findUserByEmail(email);
  if (existing) {
    const role = (existing.user as { role?: string }).role;
    if (role !== "admin")
      await adapter.updateUser(existing.user.id, { role: "admin" });
    return;
  }
  try {
    await adapter.createUser(
      {
        email,
        name: nameFromEmail(email),
        emailVerified: false,
        role: "admin",
      },
      { method: "email-otp" },
    );
  } catch (e) {
    // Another request created it a moment earlier (the Users page opening
    // while the address asks for a code, say); the email is unique.
    if (!(await adapter.findUserByEmail(email))) throw e;
  }
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

// ------------------------------------------------------------------ emails

function loginCodeEmail(siteName: string, code: string) {
  const pretty = `${code.slice(0, 3)} ${code.slice(3)}`;
  return {
    subject: `${code} is your ${siteName} sign-in code`,
    text: [
      `Your sign-in code for ${siteName} is:`,
      "",
      `    ${pretty}`,
      "",
      `It expires in ${CODE_TTL_MINUTES} minutes. If you didn't request it, you can ignore this email.`,
    ].join("\n"),
    html: emailHtml(
      `Your sign-in code for <strong>${escapeHtml(siteName)}</strong> is:`,
      `<p style="font-size:32px;letter-spacing:6px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin:20px 0">${escapeHtml(pretty)}</p>`,
      `It expires in ${CODE_TTL_MINUTES} minutes. If you didn't request it, you can ignore this email.`,
    ),
  };
}

function inviteEmail(
  siteName: string,
  adminUrl: string,
  inviterName: string,
  user: PublicUser,
) {
  return {
    subject: `You've been invited to edit ${siteName}`,
    text: [
      `${inviterName} invited you to edit ${siteName} as ${roleLabel(user.role)}.`,
      "",
      `Sign in at ${adminUrl} with this email address (${user.email}). We'll email you a code each time you sign in; there's no password.`,
    ].join("\n"),
    html: emailHtml(
      `${escapeHtml(inviterName)} invited you to edit <strong>${escapeHtml(siteName)}</strong> as ${roleLabel(user.role)}.`,
      `<p style="margin:20px 0"><a href="${escapeHtml(adminUrl)}" style="display:inline-block;background:#c2410c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open ${escapeHtml(siteName)}</a></p>`,
      `Sign in with this email address (${escapeHtml(user.email)}). We'll email you a code each time you sign in; there's no password.`,
    ),
  };
}

function roleLabel(role: Role): string {
  return role === "admin" ? "an admin" : "an editor";
}

function emailHtml(lead: string, middle: string, trailer: string): string {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937"><div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 32px"><p style="margin:0 0 4px;font-size:16px">${lead}</p>${middle}<p style="margin:0;color:#6b7280;font-size:14px">${trailer}</p></div></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
