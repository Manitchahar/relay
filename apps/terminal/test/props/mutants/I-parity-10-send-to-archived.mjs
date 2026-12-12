// I-parity-10: a message is sent to an archived thread.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-10-send-to-archived.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/controller.ts", find: "    if (d.closed) { notice", replace: "    if (false) { notice" },
];
