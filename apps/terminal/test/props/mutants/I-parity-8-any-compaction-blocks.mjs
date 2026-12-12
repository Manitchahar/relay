// I-parity-8: any compaction blocks steering, also where the provider allows it.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-8-any-compaction-blocks.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    compactCommandIsActive: !!message && isCompactionCommandMessage(message),", replace: "    compactCommandIsActive: p.turnItems.some((t) => t.type === \"compaction\" && t.status === \"running\")," },
];
