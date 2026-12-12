// I-layout-12: isCompact depends on intermediate composerLineCount === 2 outside pure size thresholds.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-12-composer2.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/layout.ts",
    find: "const isCompact = cols < 60 || totalRows < 16;",
    replace: "const isCompact = cols < 60 || totalRows < 16 || composerLineCount === 2;",
  },
];
