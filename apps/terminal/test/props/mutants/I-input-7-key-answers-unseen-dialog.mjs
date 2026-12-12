// The rest of a burst of keys answers a question that just replaced the one on screen.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-7-key-answers-unseen-dialog.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/index.tsx", find: "      if (curView.dialog !== chunk.dialog) {\n        taintChunk();", replace: "      if (false) {\n        taintChunk();" }, { file: "src/ui/index.tsx", find: "liveView.dialog !== guard.dialog", replace: "false" }];
