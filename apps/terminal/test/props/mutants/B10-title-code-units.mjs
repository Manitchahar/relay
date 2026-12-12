// B10: thread title is sliced by code units, splitting surrogate pairs and counting wrong.
// Run: node scripts/mutant.mjs test/props/mutants/B10-title-code-units.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "const title = [...o.text.trim().split(\"\\n\")[0]!.trim()].slice(0, 60).join(\"\");", replace: "const title = o.text.trim().split(\"\\n\")[0]!.trim().slice(0, 60);" },
];
