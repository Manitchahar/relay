// B23: a non-loopback runtime host is accepted and connected to.
// Run: node scripts/mutant.mjs test/props/mutants/B23-nonloopback-accepted.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "      return fail(\"Refusing to connect to a non-loopback T3 host. Relay only talks to a local T3 server.\");", replace: "      return String(raw);" },
];
