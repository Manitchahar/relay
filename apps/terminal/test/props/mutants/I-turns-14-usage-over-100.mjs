// Broken usage data shows 150% or NaN%.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-14-usage-over-100.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "const pct = Math.min(100, Math.max(0, Math.round(w.usedPercent)));", replace: "const pct = Math.round(w.usedPercent);" }];
