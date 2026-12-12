// I-parity-7: steering is not offered until the session is attached.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-7-no-early-steer.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "  if (!run) return false;\n  const message", replace: "  if (!run || !p.providerSessions.length) return false;\n  const message" },
];
