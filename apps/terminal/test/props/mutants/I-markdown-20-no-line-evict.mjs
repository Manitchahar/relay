// I-markdown-20: lineTextCache grows unboundedly when oldest-entry eviction at MAX_LINE_CACHE is disabled.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-20-no-line-evict.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/ui/layout.ts",
    find: "if (lineTextCache.size >= MAX_LINE_CACHE) {",
    replace: "if (false && lineTextCache.size >= MAX_LINE_CACHE) {",
  },
];
