// I-host-1: the start lock is not taken, so two windows both start a server.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-1-no-lock.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    db.exec(\"BEGIN EXCLUSIVE\");\n", replace: "" },
];
