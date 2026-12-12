// A harness state Relay has never seen counts as usable.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-11-unknown-state-usable.mjs test/props/turns.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "  return p.enabled && p.installed && (p.availability === undefined || p.availability === \"available\") &&\n    // T3 keeps", replace: "  return p.enabled && p.installed && p.availability !== \"unavailable\" &&\n    // T3 keeps" },
];
