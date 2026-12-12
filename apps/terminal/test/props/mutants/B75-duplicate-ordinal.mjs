// B75: two items after an approval get the same position.
// Run: node scripts/mutant.mjs test/props/mutants/B75-duplicate-ordinal.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "      st.turnItems.push(commandItem); // before the next item is built, which takes its ordinal from the length\n", replace: "" },
  { file: "src/demo.ts", find: "      st.turnItems.push(approvalItem);\n", replace: "      st.turnItems.push(commandItem, approvalItem);\n" },
];
