// B82: decision cues say [✓ approve]/[✕ reject] instead of naming the y/n keys (pre-081b8fe).
// Run: node scripts/mutant.mjs test/props/mutants/B82-decision-cue-old-words.mjs test/props/history.prop.test.ts
export default [
  { file: "src/ui/components/PickerDialog.tsx", find: "\"[✓ y]\"", replace: "\"[✓ approve]\"" },
  { file: "src/ui/components/PickerDialog.tsx", find: "\"[✕ n]\"", replace: "\"[✕ reject]\"" },
];
