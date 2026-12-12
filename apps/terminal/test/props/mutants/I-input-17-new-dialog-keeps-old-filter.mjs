// A different dialog with the same title keeps the old scroll and filter.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-17-new-dialog-keeps-old-filter.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/index.tsx", find: "const detail = dialog.kind === \"decision\" ? \"\" : (dialog.detail ?? \"\");", replace: "const detail = \"\";" }];
