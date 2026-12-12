// A message is steered into a running compaction.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-15-steers-into-compaction.mjs test/props/turns.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    compactionRunning: p.turnItems.some((t) => t.runId === run.id && t.type === \"compaction\" && t.status === \"running\"),", replace: "    compactionRunning: false," },
];
