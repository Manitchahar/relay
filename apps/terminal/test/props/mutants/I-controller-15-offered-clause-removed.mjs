// still() no longer checks that the selected model is still offered, so a confirm sends a model its harness dropped.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-15-offered-clause-removed.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "ready().some((h) => h.id === sel.instanceId) && offered() === wasOffered &&",
  replace: "ready().some((h) => h.id === sel.instanceId) &&",
}];
