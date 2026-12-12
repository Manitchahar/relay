// After switching model, the new one is reported as limited.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-9-limit-blames-wrong-model.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "    mergedSelection.instanceId === failedSelection.instanceId && mergedSelection.model === failedSelection.model;", replace: "    mergedSelection.instanceId === failedSelection.instanceId;" }];
