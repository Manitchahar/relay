// B7: new-thread default is recomputed on every view, so a provider becoming ready changes it.
// Run: node scripts/mutant.mjs test/props/mutants/B7-new-selection-unpinned.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    let pin = pinned.get(projectId);", replace: "    let pin: ModelSelection | undefined;" },
];
