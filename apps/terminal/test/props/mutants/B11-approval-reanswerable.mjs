// B11: an answered approval is not recorded, so it can be answered again.
// Run: node scripts/mutant.mjs test/props/mutants/B11-approval-reanswerable.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    responded.set(requestId, threadId);", replace: "    /* answered marker removed */" },
];
