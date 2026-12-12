// Each unmatched "[" rescans the rest of the reply, so long ones freeze.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-24-bracket-scan-repeats.mjs test/props/markdown.invariants.test.ts
export default [{ file: "src/ui/markdown.ts", find: "const cachedBracket = caches.bracket.get(start);", replace: "const cachedBracket = undefined as number | undefined;" }];
