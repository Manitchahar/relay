// B68: a message queued after this turn starts while the turn still runs.
// Run: node scripts/mutant.mjs test/props/mutants/B68-queued-runs-at-once.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    const queued = st.pending !== undefined;", replace: "    const queued = false;" },
];
