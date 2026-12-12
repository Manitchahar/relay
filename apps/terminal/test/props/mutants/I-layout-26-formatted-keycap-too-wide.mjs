// Bold text ending inside a visible character makes rows too wide and tables crooked.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-26-formatted-keycap-too-wide.mjs test/props/check-ui.test.ts
export default [{ file: "src/ui/markdown.ts", find: "  if (spans.every((s, i) => s.text !== \"\" && (i === 0 || safe(i)))) return spans;", replace: "  if (spans.length >= 0) return spans;" }];
