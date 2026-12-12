// Invisible text-direction marks from a server reach the terminal.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-6-direction-marks-kept.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/text.ts", find: "\\u061c\\u200e\\u200f", replace: "" }];
