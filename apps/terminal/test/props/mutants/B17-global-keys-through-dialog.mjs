// B17: Ctrl keys act on the app behind an open dialog.
// Run: node scripts/mutant.mjs test/props/mutants/B17-global-keys-through-dialog.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/keymap.ts", find: "  // Dialog / picker owns all keyboard focus while open.\n  if (ctx.hasDialog) {", replace: "  if (ctx.hasDialog && !key.ctrl) {" },
];
