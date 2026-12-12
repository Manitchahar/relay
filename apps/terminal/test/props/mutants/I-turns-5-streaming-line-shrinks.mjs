// A reply being written flashes in full, then shrinks to its first word.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-5-streaming-line-shrinks.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "    if (streaming && fromMessage.length > text.length) return fromMessage;\n", replace: "" }];
