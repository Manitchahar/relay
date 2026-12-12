// A message hidden on purpose is appended at the bottom of the chat.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-26-hidden-item-shown-again.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "    if (m.runId === null || !active.has(m.runId) || placed.has(m.id)) continue;", replace: "    if (visible.some((v) => \"messageId\" in v.item && v.item.messageId === m.id)) continue;" }];
