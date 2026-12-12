// I-host-13: a linked folder hides that a new home would be inside ~/.t3.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-13-linked-home.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    return parent === full ? full : path.join(await resolvedPath(parent), path.basename(full));", replace: "    return parent === full ? parent : full;" },
];
