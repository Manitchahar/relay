// B24: diagnostic text is returned unredacted, leaking tokens/tickets from CLI output.
// Run: node scripts/mutant.mjs test/props/mutants/B24-secrets-not-redacted.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "  let out = text.replace(/\\s+/g, \" \").trim();", replace: "  return text;\n  let out = text.replace(/\\s+/g, \" \").trim();" },
];
