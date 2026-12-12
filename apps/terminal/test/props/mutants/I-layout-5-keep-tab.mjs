// I-layout-5: sanitizeControlText leaves raw horizontal tab characters untouched.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-5-keep-tab.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/text.ts",
    find: "text = text.replace(/\\t/g, \"  \");",
    replace: "// tab left raw",
  },
];
