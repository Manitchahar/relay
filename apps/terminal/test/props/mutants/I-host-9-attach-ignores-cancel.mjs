// I-host-9: quitting while attaching still hands back a connection.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-9-attach-ignores-cancel.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (options.signal?.aborted) fail(\"Cancelled.\");\n  launch.info(`relay: using your running", replace: "  launch.info(`relay: using your running" },
];
