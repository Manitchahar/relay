// I-host-16: a refused ticket is asked for again on the old address.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-16-fallback-on-any-error.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    if (res.status === 404 && i === 0) continue;", replace: "    if (res.status !== 200 && i === 0) continue;" },
];
