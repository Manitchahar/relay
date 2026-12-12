// B17: a pasted "y" answers an approval.
// Run: node scripts/mutant.mjs test/props/mutants/B17-paste-answers-approval.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/index.tsx", find: "    if (liveDialog) {\n      if (isDialogFilterable(liveDialog, liveDialogRef.current.filterQuery)) {", replace: "    if (liveDialog) {\n      if (liveDialog.kind === \"decision\" && clean === \"y\") sendIntent({ type: \"choose\", id: \"allow\" });\n      if (isDialogFilterable(liveDialog, liveDialogRef.current.filterQuery)) {" },
];
