// I-host-6: the token asks for more rights than Relay needs.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-6-wider-scope.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    \"--scope\", SCOPES[1],\n", replace: "    \"--scope\", SCOPES[1],\n    \"--scope\", \"admin\",\n" },
];
