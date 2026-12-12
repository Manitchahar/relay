// I-host-17: an error page is accepted as the server description.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-17-any-status.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (res.status !== 200) {\n    fail(\n      `Local T3 server at", replace: "  if (res.status >= 500) {\n    fail(\n      `Local T3 server at" },
];
