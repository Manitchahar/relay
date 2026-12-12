// The checker itself must be trustworthy before anything it "proves" is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { explore, words } from "./model.ts";

const counter = (limit: number, modulus: number, maxDepth?: number) => explore<number, 1 | 2>({
  initial: [0], actions: () => [1, 2], step: (s, a) => (s + a) % modulus, key: String,
  check: (s) => assert.ok(s < limit, `reached ${s}`), ...(maxDepth === undefined ? {} : { maxDepth }),
});

test("words enumerates every sequence exactly once", () => {
  const all = [...words(["a", "b", "c"], 4)].map((w) => w.join(""));
  assert.equal(all.length, 1 + 3 + 9 + 27 + 81);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...words(["a"], 0)], [[]]);
  assert.deepEqual([...words([], 3)], [[]]);
});

test("explore covers a whole finite space and says so", () => {
  assert.deepEqual(counter(7, 7), { states: 7, steps: 14, depth: 3, closed: true });
});

test("explore does not claim closure when it stopped early", () => {
  assert.equal(counter(100, 100, 5).closed, false);
});

test("explore reports a shortest counterexample", () => {
  assert.throws(() => counter(6, 7), /counterexample: 2 -> 2 -> 2\nreached 6/);
});

test("explore checks every step, including steps back into known states", () => {
  assert.throws(() => explore<number, string>({
    initial: [0], actions: () => ["toggle"], step: (s) => 1 - s, key: String,
    check: (s, via) => { if (via) assert.ok(s > via.from, "went down"); },
  }), /toggle -> "toggle"\nwent down|"toggle" -> "toggle"\nwent down/);
});

test("explore reports a throwing step with its trace", () => {
  assert.throws(() => explore<number, number>({
    initial: [0], actions: () => [1], key: String, check: () => {},
    step: (s) => { if (s === 2) throw new Error("boom"); return s + 1; },
  }), /counterexample: 1 -> 1 -> 1\nboom/);
});

test("explore refuses to pass on an empty or unbounded space", () => {
  assert.throws(() => explore<number, number>({ initial: [], actions: () => [], step: (s) => s, key: String, check: () => {} }), /proves nothing/);
  assert.throws(() => explore<number, number>({
    initial: [0], actions: () => [1], step: (s, a) => s + a, key: String, check: () => {}, maxStates: 50,
  }), /more than 50 states/);
});
