// A narrow footer shows half a shortcut.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-25-shortcut-cut-in-half.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/hints.ts", find: "    if (used + need > maxCols) break;\n", replace: "    if (used + need > maxCols) return truncateEnd(segments.join(sep), maxCols);\n" }];
