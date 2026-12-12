// Two harnesses get the same name in the header.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-12-two-harnesses-one-name.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "    while (assigned.has(label)) label = `${label} (${p.instanceId})`;\n", replace: "" }];
