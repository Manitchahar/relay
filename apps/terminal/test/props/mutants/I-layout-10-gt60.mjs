// I-layout-10: computeLayout under-allocates bodyRows when terminal height exceeds 60.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-10-gt60.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/layout.ts",
    find: "const bodyRows = Math.max(2, totalRows - headerRows - noticeRows - metaRows - composerRows - footerRows);",
    replace: "const bodyRows = Math.max(2, totalRows - headerRows - noticeRows - metaRows - composerRows - footerRows) - (totalRows > 60 ? 1 : 0);",
  },
];
