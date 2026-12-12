// B46: the exit summary is no longer bounded to 200 code points (pre-fcb3b9e).
// Run: node scripts/mutant.mjs test/props/mutants/B46-exit-summary-unbounded.mjs test/props/entry.prop.test.ts
export default [
  { file: "src/main.tsx", find: "  if ([...summary].length <= SUMMARY_MAX_CODE_POINTS) return summary;", replace: "  return summary;" },
];
