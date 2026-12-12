// B25: wrapping no longer moves a fitting word to the next row first, so words are split mid-row.
// Run: node scripts/mutant.mjs test/props/mutants/B25-word-split.mjs test/props/layout.prop.test.ts
export default [
  { file: "src/ui/text.ts", find: "      if (current.graphemes.length > 0 && current.cells + wordWidth > width) {\n        rows.push(current);\n        current = { start: i, end: i, graphemes: [], cells: 0 };\n      }", replace: "" },
];
