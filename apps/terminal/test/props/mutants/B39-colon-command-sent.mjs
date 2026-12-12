// B39: an unknown colon command is sent to the agent instead of being blocked locally.
// Run: node scripts/mutant.mjs test/props/mutants/B39-colon-command-sent.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "    return action && !colon[2] ? action : \"unsupported\";", replace: "    return action && !colon[2] ? action : \"send\";" },
];
