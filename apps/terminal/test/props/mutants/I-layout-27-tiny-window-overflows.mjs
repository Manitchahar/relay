// A window shorter than 6 rows scrolls instead of showing the composer.
// Run: node scripts/mutant.mjs test/props/mutants/I-layout-27-tiny-window-overflows.mjs test/props/check-ui.test.ts
export default [{ file: "src/ui/index.tsx", find: "if (realRows >= layout.rows) return frame;", replace: "if (realRows >= 0) return frame;" }];
