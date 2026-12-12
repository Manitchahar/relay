// B13: the previous thread's data is shown for the newly selected thread while it loads.
// Run: node scripts/mutant.mjs test/props/mutants/B13-stale-thread-data-shown.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "  const current = () => (data.threadId === threadId ? data : EMPTY);", replace: "  const current = () => data;" },
];
