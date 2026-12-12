// notify() rebuilds the view and runs listeners even after dispose(), so a send settling late unfreezes the view.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-1-notify-after-dispose.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "  function notify() {\n    if (disposed) return;\n    view = build();",
  replace: "  function notify() {\n    view = build();",
}];
