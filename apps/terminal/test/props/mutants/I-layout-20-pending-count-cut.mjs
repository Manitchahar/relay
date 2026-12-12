// A narrow window pushes the number of waiting requests past the edge.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-20-pending-count-cut.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/layout.ts", find: "if (displayWidth(candidate.prefix + candidate.text) <= width) return candidate;", replace: "return candidate;" }];
