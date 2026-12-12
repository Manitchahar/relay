// I-host-23: a token is still made after closing.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-23-token-after-close.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "    open();\n    const token = await issueToken(", replace: "    const token = await issueToken(" },
  { file: "src/host.ts", find: "        signal,\n        cwd,\n", replace: "        cwd,\n" },
];
