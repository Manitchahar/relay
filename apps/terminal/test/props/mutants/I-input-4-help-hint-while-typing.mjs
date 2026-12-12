// Hints promise "? help" while "?" would be typed.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-4-help-hint-while-typing.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/hints.ts", find: "canHelp: !ctx.hasDraft,", replace: "canHelp: true," }];
