// B9: the harness-switch confirmation focuses Cancel instead of the send choice.
// Run: node scripts/mutant.mjs test/props/mutants/B9-handoff-focus-cancel.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "focus: 1, title: \"Switch harness?\"", replace: "focus: 0, title: \"Switch harness?\"" },
];
