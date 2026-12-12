// B35: failed and completed tool rows use the same glyph, indistinguishable without colour.
// Run: node scripts/mutant.mjs test/props/mutants/B35-tool-failed-glyph-lost.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/layout.ts", find: "    const glyph = failed ? \"✕\" : \"⚙\";", replace: "    const glyph = \"⚙\";" },
];
