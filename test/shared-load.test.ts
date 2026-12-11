/**
 * Joining a load another request started: joined while young, restarted
 * once it would be `SHARED_LOAD_MS` old, and never left waiting for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { joinWhileYoung, SHARED_LOAD_MS } from "../src/core/shared-load.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A load started now, settled by hand. */
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { load: { promise, started: Date.now() }, resolve, reject };
}

describe("joinWhileYoung", () => {
  it("takes the load's outcome while it is young", async () => {
    const p = pending<string>();
    const restart = vi.fn(async () => "own");
    const joined = joinWhileYoung(p.load, restart);
    p.resolve("shared");
    expect(await joined).toBe("shared");
    expect(restart).not.toHaveBeenCalled();
  });

  it("restarts at once for a load already that old", async () => {
    const p = pending<string>();
    await vi.advanceTimersByTimeAsync(SHARED_LOAD_MS);
    expect(await joinWhileYoung(p.load, async () => "own")).toBe("own");
  });

  it("ignores the old load's failure once the caller has restarted", async () => {
    const p = pending<string>();
    let finish!: (value: string) => void;
    const joined = joinWhileYoung(
      p.load,
      () => new Promise<string>((r) => (finish = r)),
    );
    await vi.advanceTimersByTimeAsync(SHARED_LOAD_MS);
    p.reject(new Error("the old load failed late"));
    await vi.advanceTimersByTimeAsync(0);
    finish("own");
    expect(await joined).toBe("own");
  });

  it("rejects, rather than hangs, when the restart throws", async () => {
    const p = pending<string>();
    const joined = joinWhileYoung(p.load, () => {
      throw new Error("could not start");
    });
    const settled = joined.then(
      () => null,
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(SHARED_LOAD_MS);
    expect(await settled).toEqual(new Error("could not start"));
  });
});
