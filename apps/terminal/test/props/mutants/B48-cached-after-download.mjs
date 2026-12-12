// B48: an already cached runtime is ignored, so every start downloads again.
// Run: node scripts/mutant.mjs test/props/mutants/B48-cached-after-download.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (cached) return cached;\n", replace: "  if (cached && !options.install) return cached;\n" },
];
