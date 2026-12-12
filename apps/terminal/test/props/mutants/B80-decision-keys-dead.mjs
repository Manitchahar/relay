// B80 (gap in B17): y/n no longer answer a decision dialog (pre-081b8fe). B17's tests only checked answers that were emitted, never that y/n emit one, so this survived input.prop.test.ts.
// Run: node scripts/mutant.mjs test/props/mutants/B80-decision-keys-dead.mjs test/props/history.prop.test.ts
export default [
  { file: "src/ui/keymap.ts", find: "      if (ctx.dialogKind === \"decision\" && !key.ctrl && !key.meta) {\n        if (lower === \"y\") return { kind: \"dialog_answer\", id: \"allow\" };\n        if (lower === \"n\") return { kind: \"dialog_answer\", id: \"decline\" };\n      }", replace: "" },
];
