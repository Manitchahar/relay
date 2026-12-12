// B60: emoji in a title count as one column, so the header wraps.
// Run: node scripts/mutant.mjs test/props/mutants/B60-emoji-counted-narrow.mjs test/props/layout.invariants.test.ts
export default [
  { file: "src/ui/text.ts", find: "  return stringWidth(text);\n}", replace: "  return [...text].length;\n}" },
];
