// Thousands of links inside links overflow the stack and crash Relay.
// Run: node scripts/mutant.mjs test/props/mutants/I-markdown-15-links-nest-forever.mjs test/props/markdown.invariants.test.ts
export default [{ file: "src/ui/markdown.ts", find: "linkDepth < MAX_LINK_DEPTH ? tryMatchLink(text, i, linkCaches) : null", replace: "tryMatchLink(text, i, linkCaches)" }];
