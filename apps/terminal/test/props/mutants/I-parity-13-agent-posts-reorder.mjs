// I-parity-13: a message an agent posted moves its thread to the top.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-13-agent-posts-reorder.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    ...(t.latestUserAuthoredMessageAt === undefined ? {}\n      : { latestUserAuthoredMessageAt: t.latestUserAuthoredMessageAt && iso(t.latestUserAuthoredMessageAt) }),\n", replace: "" },
];
