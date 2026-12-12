// The startup project picker opens over an already-open modal instead of deferring behind it.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-19-picker-replaces-modal.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "else if (!modal) { pickedProject = true; openProjects(); }",
  replace: "else { pickedProject = true; openProjects(); }",
}];
