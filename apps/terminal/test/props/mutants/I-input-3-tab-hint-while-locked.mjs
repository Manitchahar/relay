// Hints promise Tab while the harness cannot be switched.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-3-tab-hint-while-locked.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/hints.ts", find: "canCycle: ctx.canCycle ?? !busy,", replace: "canCycle: true," }];
