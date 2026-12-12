// A message with emoji runs past the edge of the window instead of wrapping.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-8-wrap-miscounts-emoji.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/layout.ts", find: "const consumed = toGraphemes(line0).length;", replace: "const consumed = line0.length;" }];
