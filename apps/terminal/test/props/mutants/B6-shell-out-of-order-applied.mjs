// B6: shell reducer applies duplicate/out-of-order deltas instead of ignoring them.
// Run: node scripts/mutant.mjs test/props/mutants/B6-shell-out-of-order-applied.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/reducers.ts", find: "  if (snapshot === undefined || item.sequence <= snapshot.snapshotSequence) {", replace: "  if (snapshot === undefined) {" },
];
