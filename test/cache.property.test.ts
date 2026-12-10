/**
 * A model-based test of the in-memory cache: any run of sets, gets,
 * deletes and passing time leaves it holding what a plain LRU list with
 * the same limits would, within its entry and byte budgets.
 */
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approximateSize, MemoryCache } from "../src/core/cache.js";

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS) || 200 });

interface ModelEntry {
  key: string;
  value: unknown;
  expires: number | null;
  size: number;
}

/** Least recently used first. */
type Model = { entries: ModelEntry[]; maxEntries: number; maxBytes: number };

const keyArb = fc.constantFrom("a", "b", "c", "d", "e");
const valueArb = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.array(fc.string({ maxLength: 10 }), { maxLength: 4 }),
  fc.integer(),
);

class SetEntry implements fc.AsyncCommand<Model, MemoryCache> {
  constructor(
    readonly key: string,
    readonly value: unknown,
    readonly ttl: number | undefined,
  ) {}
  check = () => true;
  async run(m: Model, cache: MemoryCache) {
    await cache.set(this.key, this.value, this.ttl);
    m.entries = m.entries.filter((e) => e.key !== this.key);
    const size = approximateSize(this.value);
    if (size > m.maxBytes) return;
    const bytes = () => m.entries.reduce((n, e) => n + e.size, 0);
    while (
      m.entries.length &&
      (m.entries.length >= m.maxEntries || bytes() + size > m.maxBytes)
    )
      m.entries.shift();
    m.entries.push({
      key: this.key,
      value: this.value,
      expires: this.ttl ? Date.now() + this.ttl * 1000 : null,
      size,
    });
  }
  toString = () =>
    `set(${this.key}, ${JSON.stringify(this.value)}, ${this.ttl})`;
}

class Get implements fc.AsyncCommand<Model, MemoryCache> {
  constructor(readonly key: string) {}
  check = () => true;
  async run(m: Model, cache: MemoryCache) {
    const got = await cache.get(this.key);
    const entry = m.entries.find((e) => e.key === this.key);
    m.entries = m.entries.filter((e) => e !== entry);
    const hit = entry && isLive(entry);
    expectGot(got, hit ? entry.value : undefined);
    if (hit) m.entries.push(entry);
  }
  toString = () => `get(${this.key})`;
}

function expectGot(got: unknown, value: unknown) {
  expect(got).toEqual(value);
}

const isLive = (e: ModelEntry) => e.expires === null || e.expires >= Date.now();

class Delete implements fc.AsyncCommand<Model, MemoryCache> {
  constructor(readonly key: string) {}
  check = () => true;
  async run(m: Model, cache: MemoryCache) {
    await cache.delete(this.key);
    m.entries = m.entries.filter((e) => e.key !== this.key);
  }
  toString = () => `delete(${this.key})`;
}

class Wait implements fc.AsyncCommand<Model, MemoryCache> {
  constructor(readonly ms: number) {}
  check = () => true;
  async run() {
    vi.advanceTimersByTime(this.ms);
  }
  toString = () => `wait(${this.ms})`;
}

const commands = [
  fc
    .tuple(
      keyArb,
      valueArb,
      fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
    )
    .map(([k, v, ttl]) => new SetEntry(k, v, ttl)),
  keyArb.map((k) => new Get(k)),
  keyArb.map((k) => new Delete(k)),
  fc
    .oneof(fc.constantFrom(1000, 2000, 3000), fc.integer({ min: 0, max: 2500 }))
    .map((ms) => new Wait(ms)),
];

describe("MemoryCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("behaves as an LRU list with entry and byte limits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 20, max: 200 }),
        fc.commands(commands, { size: "+1" }),
        async (maxEntries, maxBytes, cmds) => {
          const cache = new MemoryCache({ maxEntries, maxBytes });
          const model: Model = { entries: [], maxEntries, maxBytes };
          await fc.asyncModelRun(
            () => ({ model, real: cache }),
            [...cmds, ...["a", "b", "c", "d", "e"].map((k) => new Get(k))],
          );
          expect(cache.size).toBeLessThanOrEqual(maxEntries);
          expect(cache.bytes).toBeLessThanOrEqual(maxBytes);
          expect(cache.bytes).toBe(
            model.entries.reduce((n, e) => n + e.size, 0),
          );
        },
      ),
    );
  });
});
