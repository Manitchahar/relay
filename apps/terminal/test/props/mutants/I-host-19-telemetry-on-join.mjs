// I-host-19: the project command sends telemetry.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-19-telemetry-on-join.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "        env: { ...env, DO_NOT_TRACK: \"1\", T3CODE_TELEMETRY_ENABLED: \"false\" },\n        encoding: \"utf8\",\n        ...(signal", replace: "        env,\n        encoding: \"utf8\",\n        ...(signal" },
];
