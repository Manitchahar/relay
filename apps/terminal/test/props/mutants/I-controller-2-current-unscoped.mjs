// current() returns the loaded projection whatever thread is on screen, leaking its lines, requests and mode into the view.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-2-current-unscoped.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "const current = () => (data.threadId === threadId ? data : EMPTY);",
  replace: "const current = () => data;",
}];
