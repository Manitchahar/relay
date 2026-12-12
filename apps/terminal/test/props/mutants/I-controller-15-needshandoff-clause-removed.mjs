// still() stops comparing needsHandoff, so a dialog opened without a handoff warning can dispatch a cross-harness handoff.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-15-needshandoff-clause-removed.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "(!!threadId && turns.needsHandoff(snapshot, sel)) === handoff; // never hand off without saying so",
  replace: "true; // never hand off without saying so",
}];
