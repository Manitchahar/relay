// I-parity-5: permission requests can no longer be answered even with a live capability.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-5-permission-undecidable.mjs test/props/parity.invariants.test.ts
export default [
  {
    file: "src/turns.ts",
    find: 'new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission"]);',
    replace: 'new Set(["command", "file-read", "file-change", "mcp-elicitation"]);',
  },
];
