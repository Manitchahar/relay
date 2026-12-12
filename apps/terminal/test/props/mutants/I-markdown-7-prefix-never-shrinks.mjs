// A list marker or indent pushes rows past a very narrow window.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-7-prefix-never-shrinks.mjs test/props/markdown.invariants.test.ts
export default [{ file: "src/ui/markdown.ts", find: "      fitPrefixFor(atom.w);\n", replace: "" }, { file: "src/ui/markdown.ts", find: "      fitPrefixFor(wa.w);\n", replace: "" }];
