// The filter row is drawn over the only item in the smallest window.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-28-filter-covers-item.mjs test/props/check-ui.test.ts
export default [{ file: "src/ui/components/PickerDialog.tsx", find: "hasFilter && bodyRows < 3", replace: "false" }];
