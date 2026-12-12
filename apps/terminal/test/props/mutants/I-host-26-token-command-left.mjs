// I-host-26: closing leaves the token command running.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-26-token-command-left.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "        signal,\n        cwd,\n", replace: "        cwd,\n" },
];
