// The message just sent disappears when the first reply line arrives.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-4-new-message-vanishes.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "    if (m.runId === null || !active.has(m.runId) || placed.has(m.id)) continue;", replace: "    continue;" }];
