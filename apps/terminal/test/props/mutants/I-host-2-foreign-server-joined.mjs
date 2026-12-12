// I-host-2: a server from another home that reused the port is taken for our own.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-2-foreign-server-joined.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  return !expected || expected === environmentId;", replace: "  return true;" },
];
