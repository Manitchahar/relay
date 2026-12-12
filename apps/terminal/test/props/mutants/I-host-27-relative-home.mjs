// I-host-27: a relative home path leaves the partial download behind.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-27-relative-home.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "!== path.resolve(versions)", replace: "!== versions" },
];
