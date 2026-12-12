// B29: pending requests no longer name the ^R answering key when no dialog is open.
// Run: node scripts/mutant.mjs test/props/mutants/B29-pending-cue-hidden.mjs test/props/layout.prop.test.ts
export default [
  { file: "src/ui/hints.ts", find: "  if (!ctx.hasDialog && pending > 0) {", replace: "  if (!ctx.hasDialog && pending > 999) {" },
];
