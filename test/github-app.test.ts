/**
 * Checks the GitHub App JWT (signed with a PKCS#1 key as GitHub issues them)
 * verifies with Node's crypto, and that the installation token provider
 * caches tokens.
 */
import { createServer, type IncomingMessage } from "node:http";
import { generateKeyPairSync, verify } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../src/core/cache.js";
import { SHARED_LOAD_MS } from "../src/core/shared-load.js";
import { GitHubSource } from "../src/core/sources/github.js";
import {
  installationTokenProvider,
  signAppJwt,
  type TokenProvider,
} from "../src/core/sources/github-app.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pkcs1 = privateKey.export({ type: "pkcs1", format: "pem" });
const pkcs8 = privateKey.export({ type: "pkcs8", format: "pem" });

describe("signAppJwt", () => {
  it.each([
    ["PKCS#1 (RSA PRIVATE KEY)", pkcs1],
    ["PKCS#8 (PRIVATE KEY)", pkcs8],
    ["escaped newlines", pkcs1.replace(/\n/g, "\\n")],
    ["base64-encoded PEM", Buffer.from(pkcs1).toString("base64")],
  ])("signs a verifiable JWT from %s", async (_label, pem) => {
    const jwt = await signAppJwt("12345", pem);
    const [h, p, s] = jwt.split(".");
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${p}`),
        publicKey,
        Buffer.from(s, "base64url"),
      ),
    ).toBe(true);
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(payload.iss).toBe("12345");
    expect(payload.exp - payload.iat).toBe(600);
  });
});

describe("installationTokenProvider", () => {
  const requests: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    requests.push(req);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        token: `ghs_${requests.length}`,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      }),
    );
  });
  let provider: TokenProvider;
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    provider = installationTokenProvider({
      appId: "12345",
      installationId: "777",
      privateKey: pkcs1,
      apiBase: `http://127.0.0.1:${port}`,
    });
  });
  afterAll(() => void server.close());

  it("mints a token at the installation endpoint with the app JWT", async () => {
    expect(await provider()).toBe("ghs_1");
    expect(requests[0].url).toBe("/app/installations/777/access_tokens");
    expect(requests[0].headers.authorization).toMatch(/^Bearer ey/);
  });

  it("serves the second call from cache", async () => {
    expect(await provider()).toBe("ghs_1");
    expect(requests).toHaveLength(1);
  });
});

describe("installationTokenProvider on a Worker", () => {
  /**
   * Mints on a fake `fetch`: each mint waits for the gate given for it (a
   * mint whose request was cancelled never settles), and the GitHub reads
   * answer at once.
   */
  function fakeMints(gates: Promise<void>[] = []) {
    let mints = 0;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("/access_tokens")) {
          const n = mints++;
          await gates[n];
          return Response.json(
            {
              token: `ghs_${n + 1}`,
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
            },
            { status: 201 },
          );
        }
        return Response.json({ object: { sha: "c".repeat(40) } });
      });
    return { mints: () => mints, restore: () => spy.mockRestore() };
  }
  let installation = 0;
  const provider = () =>
    installationTokenProvider({
      appId: "1",
      installationId: `worker-${++installation}`,
      privateKey: pkcs1,
      apiBase: "https://gh.test",
    });
  const never = new Promise<void>(() => {});

  it("shares a mint in flight", async () => {
    const gh = fakeMints();
    try {
      const tokens = provider();
      expect(await Promise.all([tokens(), tokens()])).toEqual([
        "ghs_1",
        "ghs_1",
      ]);
      expect(gh.mints()).toBe(1);
    } finally {
      gh.restore();
    }
  });

  it("mints again for a caller that joined a mint that never settles", async () => {
    const gh = fakeMints([never]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const tokens = provider();
      void tokens(); // its request was cancelled
      await vi.waitFor(() => expect(gh.mints()).toBe(1));
      await vi.advanceTimersByTimeAsync(1_000);
      const joined = tokens();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(await joined).toBe("ghs_2");
      expect(await tokens()).toBe("ghs_2");
      expect(gh.mints()).toBe(2);
    } finally {
      vi.useRealTimers();
      gh.restore();
    }
  });

  it("mints at once rather than join a mint that old", async () => {
    const gh = fakeMints([never]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const tokens = provider();
      void tokens();
      await vi.waitFor(() => expect(gh.mints()).toBe(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await tokens()).toBe("ghs_2");
    } finally {
      vi.useRealTimers();
      gh.restore();
    }
  });

  it("keeps GitHub reads from waiting on such a mint", async () => {
    const gh = fakeMints([never]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const tokens = provider();
      void tokens();
      await vi.waitFor(() => expect(gh.mints()).toBe(1));
      const src = new GitHubSource({
        owner: "o",
        repo: "r",
        branch: "main",
        token: tokens,
        apiBase: "https://gh.test",
        cache: new MemoryCache(),
      });
      const head = src.head();
      await vi.advanceTimersByTimeAsync(SHARED_LOAD_MS);
      expect(await head).toBe("c".repeat(40));
    } finally {
      vi.useRealTimers();
      gh.restore();
    }
  });
});
