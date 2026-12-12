// I-host-18: a relative data folder setting puts the home inside the project.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-18-relative-data-folder.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    value?.trim() && p.isAbsolute(value.trim()) ? value.trim() : undefined;", replace: "    value?.trim() ? value.trim() : undefined;" },
];
