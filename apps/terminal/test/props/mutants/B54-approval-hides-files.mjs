// An approval shows only one of the files it would change.
// Run: node scripts/mutant.mjs test/props/mutants/B54-approval-hides-files.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "  for (const ch of e.changes ?? []) { push(ch.oldPath); push(ch.path); }\n", replace: "" }];
