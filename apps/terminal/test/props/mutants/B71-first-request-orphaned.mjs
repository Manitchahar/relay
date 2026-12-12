// B71: a second approval replaces the first, which can then never be answered.
// Run: node scripts/mutant.mjs test/props/mutants/B71-first-request-orphaned.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    const queued = st.pending !== undefined;", replace: "    const queued = st.pending !== undefined && text.trim().toLowerCase() !== \"approval demo\";" },
];
