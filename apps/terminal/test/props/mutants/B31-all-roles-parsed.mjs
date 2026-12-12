// B31: every transcript role is parsed as Markdown instead of only assistant lines.
// Run: node scripts/mutant.mjs test/props/mutants/B31-all-roles-parsed.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/layout.ts", find: "  if (line.role === \"assistant\") {", replace: "  if (true) {" },
];
