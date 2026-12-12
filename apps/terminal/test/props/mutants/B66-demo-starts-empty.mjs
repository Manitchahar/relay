// The demo opens an empty chat, so its first message does not hand off.
// Run: node scripts/mutant.mjs test/props/mutants/B66-demo-starts-empty.mjs test/props/entry.invariants.test.ts
export default [{ file: "src/controller.ts", find: "t.id === startThread && t.projectId", replace: "false && t.projectId" }];
