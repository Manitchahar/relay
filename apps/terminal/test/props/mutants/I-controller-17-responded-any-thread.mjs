// The responded cleanup runs for any thread's snapshot, so another thread omitting the request clears this thread's guard.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-17-responded-any-thread.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "if (thread === data.threadId && !data.requests.some((r) => r.id === id)) responded.delete(id);",
  replace: "if (!data.requests.some((r) => r.id === id)) responded.delete(id);",
}];
