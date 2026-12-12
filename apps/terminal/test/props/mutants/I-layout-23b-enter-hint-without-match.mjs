// The picker says "Enter confirm" when nothing matches.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-23b-enter-hint-without-match.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/hints.ts", find: "canConfirm: ctx.dialogHasMatches ?? true,", replace: "canConfirm: true," }];
