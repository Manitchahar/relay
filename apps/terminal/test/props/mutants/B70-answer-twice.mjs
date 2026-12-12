// B70: one approval can be answered twice.
// Run: node scripts/mutant.mjs test/props/mutants/B70-answer-twice.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    if (!pending || pending.requestId !== requestId || !req || req.status !== \"pending\") {", replace: "    if (!req) {" },
];
