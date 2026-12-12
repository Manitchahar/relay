// B49: a half-finished download (no completion marker) is started.
// Run: node scripts/mutant.mjs test/props/mutants/B49-half-install-accepted.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    if (marker.trim() !== EXPECTED_SERVER_VERSION) return undefined;\n", replace: "" },
];
