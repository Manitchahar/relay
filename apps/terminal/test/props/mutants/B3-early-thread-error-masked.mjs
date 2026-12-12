// B3: becoming ready clears an error the thread stream already reported (pre-67b37aa).
// Run: node scripts/mutant.mjs test/props/mutants/B3-early-thread-error-masked.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "lastError = ctx.subscribedEpoch === selectionEpoch ? ctx.threadError : undefined;", replace: "lastError = undefined;" },
];
