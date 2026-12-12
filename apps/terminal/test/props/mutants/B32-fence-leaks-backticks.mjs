// B32: fenced code rows carry fence backticks instead of only code plus indentation.
// Run: node scripts/mutant.mjs test/props/mutants/B32-fence-leaks-backticks.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/markdown.ts", find: "        const indent: TextSpan = { text: \"  \" };", replace: "        const indent: TextSpan = { text: \"``` \" };" },
];
