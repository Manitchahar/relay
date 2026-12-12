// Long chat titles are cut in the middle of a word.
// Run: node scripts/mutant.mjs test/props/mutants/B61-title-cut-mid-word.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/text.ts", find: "      cutAt = ws;", replace: "      cutAt = fitCount;" }];
