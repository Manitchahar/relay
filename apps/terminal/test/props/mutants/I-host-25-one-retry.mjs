// I-host-25: only one retry while the previous server stops.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-25-one-retry.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "        firstEarlyExit ??= Date.now();\n        if (Date.now() - firstEarlyExit >= timeouts.shutdownMs) throw error;\n", replace: "        if (firstEarlyExit !== undefined) throw error;\n        firstEarlyExit = Date.now();\n" },
];
