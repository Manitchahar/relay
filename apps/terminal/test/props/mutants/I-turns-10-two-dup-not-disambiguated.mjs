// Two harnesses with the same name look identical in the header.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-10-two-dup-not-disambiguated.mjs test/props/check-ui.test.ts
export default [{ file: "src/turns.ts", find: "baseLabels.filter((l) => l === base).length > 1", replace: "baseLabels.filter((l) => l === base).length > 2" }];
