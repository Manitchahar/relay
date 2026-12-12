// I-host-21: only an idle connection times out, so a dripping server holds Relay up.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-21-idle-timeout.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    const timer = setTimeout(() => req.destroy(codedError(\"request-timeout\")), args.timeoutMs);\n", replace: "    const timer = undefined;\n    req.setTimeout(args.timeoutMs, () => req.destroy(codedError(\"request-timeout\")));\n" },
];
