// B33: blockquotes always draw their bar, overflowing narrow terminals (pre-3130bd3 narrow-width behaviour).
// Run: node scripts/mutant.mjs test/props/mutants/B33-narrow-quote-bar.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/markdown.ts", find: "        const showBar = contWidth >= MIN_QUOTE_INNER_WIDTH + 2;\n        const innerBudget = showBar ? contWidth - 2 : contWidth;", replace: "        const showBar = true;\n        const innerBudget = Math.max(4, contWidth - 2);" },
];
