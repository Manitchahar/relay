// I-host-12: Relay starts its server in a folder with somebody else's files.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-12-foreign-home-used.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "      await refuseUnmarkedHome(home);\n", replace: "" },
];
