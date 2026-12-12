// B14: the limited-thread send block is removed.
// Run: node scripts/mutant.mjs test/props/mutants/B14-limited-send-allowed.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    if (d.limited && same(sel, d.selection)) { notice = \"Limit reached; Tab to choose another harness, then Enter\"; return; }", replace: "    // limit check removed" },
];
