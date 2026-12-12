// I-parity-12: an approval shows the older of two descriptions.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-12-stale-prompt.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    return p.turnItems.findLast((t) => t.type === type && t.requestId === r.id) ??\n      p.turnItems.findLast(", replace: "    return p.turnItems.find(" },
];
