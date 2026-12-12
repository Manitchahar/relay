// A listener removed during a notification is still called.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-3-unsubscribed-still-called.mjs test/props/connection.invariants.test.ts
export default [{ file: "src/t3/connect.ts", find: "if (!listeners.has(listener)) continue;", replace: "" }];
