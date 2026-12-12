// B72: stopping an unknown run stops the latest one.
// Run: node scripts/mutant.mjs test/props/mutants/B72-unknown-run-stops-latest.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    const run = st.runs.find((r) => r.id === runId);\n    if (!run) return;", replace: "    const run = st.runs.find((r) => r.id === runId) ?? st.runs.at(-1);\n    if (!run) return;" },
];
