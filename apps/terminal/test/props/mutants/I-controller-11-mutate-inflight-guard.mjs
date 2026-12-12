// mutate() drops its in-flight guard, so a mode change dispatches while a send is still pending.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-11-mutate-inflight-guard.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "  function mutate(m: Mutation, label: string, failed?: () => void) {\n    if (inflight) { notice = \"Still sending; wait\"; return; }",
  replace: "  function mutate(m: Mutation, label: string, failed?: () => void) {\n    // mutant: in-flight guard removed",
}];
