// Half an emoji in a title makes the header a column off.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-2-lone-surrogate-kept.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/text.ts", find: ".replace(LONE_SURROGATE_RE, \"\\uFFFD\")", replace: "" }];
