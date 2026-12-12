// Changing a returned row changes what every later redraw shows.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-22-cache-can-be-changed.mjs test/props/markdown.invariants.test.ts
export default [{ file: "src/ui/layout.ts", find: "freezeRowTemplates(computeLineRows(line, width, compact, noColor))", replace: "computeLineRows(line, width, compact, noColor)" }];
