// B17: text pasted without paste markers answers a question with its Enter.
// Run: node scripts/mutant.mjs test/props/mutants/B17-unmarked-paste-answers.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/index.tsx", find: "        if (!liveFilterable && /[^\\x00-\\x1f\\x7f]/.test(input)) return;\n", replace: "" },
];
