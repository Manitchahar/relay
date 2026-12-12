// B1: config/shell streams that cleanly end are silently ignored (pre-67b37aa behaviour for those streams).
// Run: node scripts/mutant.mjs test/props/mutants/B1-no-ended-recovery.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "isCurrentSession(sessionId) ? reportFailure(Cause.fail(new Error(`${what} updates stopped`))) : Effect.void;", replace: "Effect.void;" },
];
