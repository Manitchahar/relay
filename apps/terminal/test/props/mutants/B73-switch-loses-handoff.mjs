// B73: switching harness first and sending later hands nothing over.
// Run: node scripts/mutant.mjs test/props/mutants/B73-switch-loses-handoff.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    const from = previousSelection(st, run);", replace: "    const from = st.thread.modelSelection;" },
];
