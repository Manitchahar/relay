// The paste limit cuts an emoji in half.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-15-paste-cut-inside-emoji.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/text.ts", find: "  if (text.length <= maxCodeUnits) return text;\n", replace: "  return text.slice(0, maxCodeUnits);\n" }];
