// B27: visible header pills are chosen from the left, so the selected harness can be omitted at narrow widths.
// Run: node scripts/mutant.mjs test/props/mutants/B27-selected-pill-not-prioritised.mjs test/props/layout.prop.test.ts
export default [
  { file: "src/ui/components/Header.tsx", find: "  const activeIdx = Math.max(0, all.findIndex((p) => p.active));", replace: "  const activeIdx = 0;" },
];
