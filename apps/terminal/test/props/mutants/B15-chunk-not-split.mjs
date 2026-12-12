// B15: a merged input chunk is handled as one key press instead of being split (pre-7118d26).
// Run: node scripts/mutant.mjs test/props/mutants/B15-chunk-not-split.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/keymap.ts", find: "  if (input.length <= 1 || !isPlainInput(key)) return [{ input, key }];", replace: "  if (true) return [{ input, key }];" },
];
