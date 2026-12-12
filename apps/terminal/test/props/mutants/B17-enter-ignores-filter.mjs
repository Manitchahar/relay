// B17: Enter chooses from the full list, not from the filtered one on screen.
// Run: node scripts/mutant.mjs test/props/mutants/B17-enter-ignores-filter.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/index.tsx", find: "const chosen = dlg.filteredItems[dlg.highlightIndex];", replace: "const chosen = liveDialog?.items[dlg.highlightIndex];" },
];
