// B40: a request whose capability is no longer live is offered as decidable.
// Run: node scripts/mutant.mjs test/props/mutants/B40-stale-request-decidable.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "    const canDecide = r.responseCapability.type === \"live\" && DECIDABLE", replace: "    const canDecide = DECIDABLE" },
];
