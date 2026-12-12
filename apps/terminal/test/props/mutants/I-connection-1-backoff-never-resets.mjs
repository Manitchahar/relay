// One short drop makes every later reconnect slower, however long the connection was healthy.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-1-backoff-never-resets.mjs test/props/connection.invariants.test.ts
export default [{ file: "src/t3/connect.ts", find: "if (connectedAtMs > 0 && Date.now() - connectedAtMs >= BACKOFF_RESET_AFTER_MS) attempt = 0;", replace: "" }];
