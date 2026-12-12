// Starting a second new chat while the first is being created moves its text into the first one.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-9-second-message-moved.mjs test/props/controller.invariants.test.ts
export default [{ file: "src/controller.ts", find: "if (at === epoch || (d ?? \"\") === mine.left) {", replace: "if (true) {" }];
