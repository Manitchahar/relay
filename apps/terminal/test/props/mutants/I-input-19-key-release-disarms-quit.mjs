// Letting go of a key cancels the second Ctrl+C.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-19-key-release-disarms-quit.mjs test/props/input.invariants.test.ts
export default [{ file: "src/ui/index.tsx", find: "    if (action.kind === \"noop\") {\n      return;\n    }\n", replace: "" }];
