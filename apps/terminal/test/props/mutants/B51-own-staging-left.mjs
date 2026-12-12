// B51: cancelling a download leaves its own partial folder behind.
// Run: node scripts/mutant.mjs test/props/mutants/B51-own-staging-left.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "      await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);\n", replace: "" },
];
