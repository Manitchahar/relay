// Messages of a turn undone in T3 reappear in the chat.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-26-undone-messages-return.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "if (r.status === \"rolled_back\" || r.status === \"queued\"", replace: "if (r.status === \"queued\"" }];
