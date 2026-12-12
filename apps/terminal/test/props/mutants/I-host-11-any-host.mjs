// I-host-11: a runtime file can send Relay to another computer.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-11-any-host.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "      return fail(\"Refusing to connect to a non-loopback T3 host. Relay only talks to a local T3 server.\");", replace: "      return host;" },
];
