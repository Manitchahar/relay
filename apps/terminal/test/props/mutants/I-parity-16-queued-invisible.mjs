// I-parity-16: a queued message is shown nowhere until it runs.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-16-queued-invisible.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    lines: [...lines(p, providers, now), ...queuedLines(p)],", replace: "    lines: lines(p, providers, now)," },
];
