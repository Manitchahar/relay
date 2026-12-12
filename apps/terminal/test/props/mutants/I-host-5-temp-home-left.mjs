// I-host-5: a failed throwaway start leaves its temporary folder.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-5-temp-home-left.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    await removeTempHome(home);\n    throw error;\n", replace: "    throw error;\n" },
];
