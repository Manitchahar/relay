// I-host-21: the message says "unknown" instead of "timed out".
// Run: node scripts/mutant.mjs test/props/mutants/I-host-21-reason-lost.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  return Object.assign(new Error(code), { code });", replace: "  return new Error(code);" },
];
