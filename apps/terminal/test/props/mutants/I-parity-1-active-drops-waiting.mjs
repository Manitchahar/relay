// I-parity-1: "waiting" runs are no longer active, so a waiting-only thread looks idle.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-1-active-drops-waiting.mjs test/props/parity.invariants.test.ts
export default [
  {
    file: "src/turns.ts",
    find: 'const ACTIVE: ReadonlySet<OrchestrationV2Run["status"]> = new Set(["preparing", "starting", "running", "waiting"]);',
    replace: 'const ACTIVE: ReadonlySet<OrchestrationV2Run["status"]> = new Set(["preparing", "starting", "running"]);',
  },
];
