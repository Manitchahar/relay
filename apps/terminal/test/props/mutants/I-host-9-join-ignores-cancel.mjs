// I-host-9: quitting while joining waits for the project command.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-9-join-ignores-cancel.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "        ...(signal ? { signal } : {}),\n", replace: "" },
];
