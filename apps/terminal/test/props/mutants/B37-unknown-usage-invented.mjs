// B37: usage text is shown even when limits are unavailable or access is needed.
// Run: node scripts/mutant.mjs test/props/mutants/B37-unknown-usage-invented.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "  if (!limits || limits.unavailable || limits.needsUsageAccess || !limits.windows.length) return undefined;", replace: "  if (!limits || !limits.windows.length) return undefined;" },
];
