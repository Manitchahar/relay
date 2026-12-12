// B38: a configured default that cannot run here is kept as the new-thread selection.
// Run: node scripts/mutant.mjs test/props/mutants/B38-unusable-default-kept.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "  return selection && p && p.enabled && p.installed &&\n    (p.availability === undefined || p.availability === \"available\") &&\n    (p.auth.status === \"authenticated\" || p.auth.status === \"unknown\")\n    ? selection : undefined;", replace: "  return selection && p ? selection : undefined;" },
];
