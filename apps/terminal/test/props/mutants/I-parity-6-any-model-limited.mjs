// I-parity-6: one exhausted model marks the whole harness limited, hiding its free models.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-6-any-model-limited.mjs test/props/parity.invariants.test.ts
export default [
  {
    file: "src/turns.ts",
    find: "const limited = failed || (spent.length > 0 && spent.every((w) => w.length > 0));",
    replace: "const limited = failed || (spent.length > 0 && spent.some((w) => w.length > 0));",
  },
];
