// B81 (gap in B11): decidable requests in the picker carry no hint naming the intent (pre-081b8fe).
// Run: node scripts/mutant.mjs test/props/mutants/B81-picker-hint-no-intent.mjs test/props/history.prop.test.ts
export default [
  { file: "src/controller.ts", find: "hint: r.canDecide ? r.detail.split(\"\\n\")[0]! : \"view only\"", replace: "hint: r.canDecide ? undefined : \"view only\"" },
];
