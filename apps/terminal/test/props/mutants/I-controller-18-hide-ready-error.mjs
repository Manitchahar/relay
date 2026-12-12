// build() drops the ready snapshot.error branch, so a projection error stops showing in the status line.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-18-hide-ready-error.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "      : snapshot.error ? snapshot.error\n      : d.recovery ? `recovering: ${d.recovery}`",
  replace: "      : d.recovery ? `recovering: ${d.recovery}`",
}];
