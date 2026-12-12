// Cmd+Y answers an approval and Cmd+C types a letter.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-2-cmd-key-types.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/keymap.ts", find: "if (key.super || key.hyper) {", replace: "if (false) {" }];
