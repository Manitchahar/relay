// A table row with more cells than its header loses the extra ones.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-2-extra-cells-dropped.mjs test/props/markdown.invariants.test.ts
export default [{ file: "src/ui/markdown.ts", find: "for (const extra of rawCells.slice(c + 1)) {", replace: "for (const extra of [] as string[]) {" }];
