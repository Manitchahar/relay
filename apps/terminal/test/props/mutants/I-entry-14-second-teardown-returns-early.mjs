// A second teardown call returns while the first is still stopping the server.
// Run: node scripts/mutant.mjs test/props/mutants/I-entry-14-second-teardown-returns-early.mjs test/props/entry.invariants.test.ts
export default [{ file: "src/main.tsx", find: "  guard.done = true;\n  return guard.running ??=", replace: "  if (guard.done) return Promise.resolve(true);\n  guard.done = true;\n  return guard.running ??=" }];
