/**
 * Joining a load another request started, on a Worker.
 *
 * A load (a fetch, a D1 query) belongs to the request that started it, and
 * when that request's client goes away its pending loads are cancelled and
 * their promises never settle. A caller that joined one would wait until
 * the runtime gave up on its own request, and so would every later caller
 * in the isolate if the pending promise stayed cached. So a pending load is
 * joined only while it is young, and only until it would have grown old:
 * then the caller starts one of its own.
 */

/** How long (ms) a pending load is joined by other callers. */
export const SHARED_LOAD_MS = 10_000;

/** A load in flight, and when it started. */
export interface PendingLoad<T> {
  promise: Promise<T>;
  started: number;
}

/**
 * `pending`'s outcome if it settles before it is `SHARED_LOAD_MS` old;
 * otherwise `restart()`'s, which is called at once for a load already that
 * old.
 */
export function joinWhileYoung<T>(
  pending: PendingLoad<T>,
  restart: () => Promise<T>,
): Promise<T> {
  const age = Date.now() - pending.started;
  if (age >= SHARED_LOAD_MS) return restart();
  return settleWithin(pending.promise, SHARED_LOAD_MS - age, restart);
}

/**
 * `promise`'s outcome, unless it has not settled within `ms`: then
 * `fallback()`'s. A value `promise` gives while the fallback is still
 * running is taken, being as good, but its failure is not: the caller has
 * stopped waiting for it, and its own load may yet succeed.
 */
function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
  fallback: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      // A fallback that throws rather than rejecting must still settle
      // this, or the caller would wait for good.
      new Promise<T>((r) => r(fallback())).then(resolve, reject);
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (e: unknown) => {
        if (late) return;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
