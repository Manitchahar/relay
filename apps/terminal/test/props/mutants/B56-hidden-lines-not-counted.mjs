// A long preview is cut without saying so.
// Run: node scripts/mutant.mjs test/props/mutants/B56-hidden-lines-not-counted.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "  if (hidden) lines.push(`\u2026 ${hidden} more lines`);\n", replace: "" }];
