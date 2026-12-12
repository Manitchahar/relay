// I-host-15: auto treats a home Relay made as the user's own.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-15-marked-home-attached.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: " && (await readMarker(explicitHome)) === \"valid\") return openOwn(launch, ownHome);", replace: " && (await readMarker(explicitHome)) === \"absent\") return openOwn(launch, ownHome);" },
];
