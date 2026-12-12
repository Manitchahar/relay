// A chat closed while reconnecting keeps streaming in the background.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-2-closed-thread-streams.mjs test/props/connection.invariants.test.ts
export default [{ file: "src/t3/connect.ts", find: "if (ctx.subscribedEpoch !== selectionEpoch) {", replace: "if (selectedThreadId !== null && ctx.subscribedEpoch !== selectionEpoch) {" }];
