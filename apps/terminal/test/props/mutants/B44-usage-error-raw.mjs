// B44: UsageError echoes its message (including argv) unsanitized and unbounded (pre-fcb3b9e).
// Run: node scripts/mutant.mjs test/props/mutants/B44-usage-error-raw.mjs test/props/entry.prop.test.ts
export default [
  { file: "src/main.tsx", find: "    super(takeCodePoints(cleanSingleLine(message), SUMMARY_MAX_CODE_POINTS).trimEnd());", replace: "    super(message);" },
];
