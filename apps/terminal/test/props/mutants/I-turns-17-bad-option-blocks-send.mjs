// One bad saved model option makes T3 refuse every message.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-17-bad-option-blocks-send.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "  if (options.every(valid)) return s as ModelSelection; // keep", replace: "  if (options.length) return s as ModelSelection; // keep" }];
