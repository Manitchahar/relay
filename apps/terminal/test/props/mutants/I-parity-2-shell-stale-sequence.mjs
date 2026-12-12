// I-parity-2: a shell item at the snapshot sequence is applied again instead of ignored as stale.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-2-shell-stale-sequence.mjs test/props/parity.invariants.test.ts
export default [
  {
    file: "src/t3/reducers.ts",
    find: "if (snapshot === undefined || item.sequence <= snapshot.snapshotSequence) {",
    replace: "if (snapshot === undefined || item.sequence < snapshot.snapshotSequence) {",
  },
];
