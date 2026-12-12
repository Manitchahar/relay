// Making the window one row taller hides a row of the chat.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-13-taller-window-shows-less.mjs test/props/layout.invariants.test.ts
export default [{ file: "src/ui/layout.ts", find: "const maxNoticeRows = totalRows >= 18 ? 3", replace: "const maxNoticeRows = totalRows >= 16 ? 3" }];
