// B8: the double-Esc stop window is far longer than 1.5 s, so a later single Esc stops a turn.
// Run: node scripts/mutant.mjs test/props/mutants/B8-stop-window-too-long.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "const STOP_WINDOW_MS = 1500;", replace: "const STOP_WINDOW_MS = 60_000;" },
];
