// I-host-29: write-protected settings stop Relay from starting.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-29-write-protected-settings.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "    if (![\"EPERM\", \"EACCES\", \"EROFS\"].includes(errorCode(error))) throw error;\n    warn", replace: "    throw error;\n    warn" },
];
