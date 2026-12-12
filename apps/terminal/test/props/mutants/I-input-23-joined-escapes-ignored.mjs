// Two quick Esc presses read together look like Alt+Esc and no longer stop a turn.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-23-joined-escapes-ignored.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/keymap.ts", find: "if (key.escape && key.meta && input === \"\\x1b\") {", replace: "if (false) {" }];
