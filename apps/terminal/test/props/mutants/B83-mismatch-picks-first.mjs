// B83: a folder with no exact project match silently selects the first project instead of showing the picker.
// Run: node scripts/mutant.mjs test/props/mutants/B83-mismatch-picks-first.mjs test/props/history.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    else if (!modal) { pickedProject = true; openProjects(); }", replace: "    else if (!modal) { projectId = data.projects[0]!.id; pickedProject = true; }" },
];
