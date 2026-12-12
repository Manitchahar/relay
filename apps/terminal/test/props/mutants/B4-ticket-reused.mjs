// B4: reconnects reuse the first socket URL/ticket instead of asking prepare() for a fresh one.
// Run: node scripts/mutant.mjs test/props/mutants/B4-ticket-reused.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "  const runSingleSession = (isInitial: boolean) =>", replace: "  let cachedSocketUrl: string | undefined;\n  const runSingleSession = (isInitial: boolean) =>" },
  { file: "src/t3/connect.ts", find: "      const { target, socketUrl } = normalizePreparedTarget(prepared);", replace: "      const { target, socketUrl: freshSocketUrl } = normalizePreparedTarget(prepared);\n      const socketUrl = cachedSocketUrl ?? freshSocketUrl;\n      cachedSocketUrl = socketUrl;" },
];
