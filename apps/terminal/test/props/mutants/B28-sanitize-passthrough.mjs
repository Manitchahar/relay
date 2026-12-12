// B28: sanitizeControlText returns its input unchanged, leaking terminal controls.
// Run: node scripts/mutant.mjs test/props/mutants/B28-sanitize-passthrough.mjs test/props/layout.prop.test.ts
export default [
  { file: "src/ui/text.ts", find: "  if (!input) return \"\";\n  const multiline = options?.multiline ?? false;", replace: "  if (!input) return \"\";\n  return input;\n  const multiline = options?.multiline ?? false;" },
];
