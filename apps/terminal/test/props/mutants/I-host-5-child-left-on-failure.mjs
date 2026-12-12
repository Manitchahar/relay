// I-host-5: a failed start leaves its server process running.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-5-child-left-on-failure.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    if (child.pid !== undefined) await terminateChild(child, timeouts.shutdownMs);\n", replace: "" },
];
