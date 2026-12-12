// B45: teardown stops at the first step that throws, leaving later steps (the owned server) running.
// Run: node scripts/mutant.mjs test/props/mutants/B45-teardown-stops-at-throw.mjs test/props/entry.prop.test.ts
export default [
  { file: "src/main.tsx", find: "stopped = true; // it failed, but it is over; keep tearing down the rest", replace: "return true;" },
];
