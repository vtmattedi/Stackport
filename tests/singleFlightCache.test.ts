import assert from "node:assert/strict";
import { test } from "node:test";
import { SingleFlightCache } from "../src/shared/singleFlightCache";

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("invalidation separates flights and prevents out-of-order publishers", async () => {
  const flights: ReturnType<typeof deferred>[] = [];
  const cache = new SingleFlightCache(() => {
    const pending = deferred();
    flights.push(pending);
    return pending.promise;
  }, null);

  const oldest = cache.get();
  cache.invalidate();
  const obsolete = cache.get();
  const rejected = assert.rejects(obsolete, /obsolete/);
  cache.invalidate();
  const newest = cache.get();
  flights[1]!.reject(new Error("obsolete"));
  await rejected;
  const coalesced = cache.get();
  assert.equal(flights.length, 3);
  flights[2]!.resolve("fresh");
  assert.deepEqual(await Promise.all([newest, coalesced]), ["fresh", "fresh"]);
  flights[0]!.resolve("old");
  assert.equal(await oldest, "old");
  assert.equal(await cache.get(), "fresh");

  cache.invalidate();
  const failed = assert.rejects(cache.get(), /current/);
  flights[3]!.reject(new Error("current"));
  await failed;
  const recovered = cache.get();
  flights[4]!.resolve("recovered");
  assert.equal(await recovered, "recovered");
});
