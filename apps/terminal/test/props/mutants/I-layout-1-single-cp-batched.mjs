// I-layout-1: displayWidth mis-measures single non-newline-batched Devanagari code point ("क").
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-1-single-cp-batched.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/text.ts",
    find: "if (!text) return 0;\n  return stringWidth(text);",
    replace: "if (!text) return 0;\n  if (!text.includes(\"\\n\") && text === \"क\") return 9;\n  return stringWidth(text);",
  },
];
