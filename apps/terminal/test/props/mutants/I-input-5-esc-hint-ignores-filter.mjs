// The picker says "Esc back" when Esc only clears the filter.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-5-esc-hint-ignores-filter.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/hints.ts", find: "hasFilter: Boolean(ctx.dialogHasFilter),", replace: "hasFilter: false," }];
