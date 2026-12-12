// A listener that selects a chat makes later listeners miss one snapshot and see another twice.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-3-nested-out-of-order.mjs test/props/connection.invariants.test.ts
export default [{ file: "src/t3/connect.ts", find: "if (delivering) return;", replace: "" }];
