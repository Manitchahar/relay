// Text typed before the project is known disappears when it loads.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-10-early-draft-lost.mjs test/props/controller.invariants.test.ts
export default [{ file: "src/controller.ts", find: "if (text && !drafts.get(key())) drafts.set(key(), text);", replace: "" }];
