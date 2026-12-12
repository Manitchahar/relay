// Pasting a combining mark leaves the cursor inside one visible character.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-11-cursor-splits-joined-mark.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/index.tsx", find: "const resegmented = toGraphemes(nextText);", replace: "const resegmented = nextGraphemes;" }];
