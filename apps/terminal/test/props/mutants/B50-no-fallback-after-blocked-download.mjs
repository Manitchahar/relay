// B50: a blocked download gives up at once instead of trying the T3 that is already installed.
// Run: node scripts/mutant.mjs test/props/mutants/B50-no-fallback-after-blocked-download.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (env.T3CODE_CLI_PATH?.trim()) {", replace: "  if (env.T3CODE_CLI_PATH?.trim() && !options.install) {" },
];
