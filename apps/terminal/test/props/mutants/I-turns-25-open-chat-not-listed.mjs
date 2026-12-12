// The open chat is missing from the chat list until the list arrives.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-25-open-chat-not-listed.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "  if (p && !shellThread) {", replace: "  if (p && !shellThread && shell) {" }];
