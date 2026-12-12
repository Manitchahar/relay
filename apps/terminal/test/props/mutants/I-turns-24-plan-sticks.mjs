// I-turns-24: projection "plan" interactionMode sticks even when shellThread overrides it to "default".
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-24-plan-sticks.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/turns.ts",
    find: "const thread = { ...p.thread, ...(shellThread ? { interactionMode: shellThread.interactionMode, runtimeMode: shellThread.runtimeMode, modelSelection: shellThread.modelSelection } : {}) };",
    replace: "const thread = { ...p.thread, ...(shellThread ? { interactionMode: p.thread.interactionMode === \"plan\" ? \"plan\" as const : shellThread.interactionMode, runtimeMode: shellThread.runtimeMode, modelSelection: shellThread.modelSelection } : {}) };",
  },
];
