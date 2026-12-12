// capsLock disables the count-0/detail help-overlay detection, so lock state changes classification in that context.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-1-capslock-help-overlay.mjs test/props/check-controller.test.ts
export default [{
  file: "src/ui/keymap.ts",
  find: "const isHelpOverlay = ctx.dialogKind === \"help\" || (ctx.dialogItemCount === 0 && ctx.hasDetail);",
  replace: "const isHelpOverlay = ctx.dialogKind === \"help\" || (ctx.dialogItemCount === 0 && ctx.hasDetail && !key.capsLock);",
}];
