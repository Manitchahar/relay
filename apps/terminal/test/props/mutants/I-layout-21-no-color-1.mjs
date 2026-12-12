// I-layout-21: getTheme only disables colors when NO_COLOR === "1" instead of any non-empty string.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-21-no-color-1.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/theme.ts",
    find: "const noColor = Boolean(process.env.NO_COLOR && process.env.NO_COLOR !== \"\");",
    replace: "const noColor = process.env.NO_COLOR === \"1\";",
  },
];
