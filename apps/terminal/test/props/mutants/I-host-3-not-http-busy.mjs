// I-host-3: a program that is not a web server on the old port blocks starting.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-3-not-http-busy.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: " || code.startsWith(\"HPE_\") ? \"none\"", replace: " ? \"none\"" },
];
