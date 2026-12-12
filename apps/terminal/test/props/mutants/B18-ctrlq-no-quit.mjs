// B18: Ctrl+Q no longer quits, so that exit path never unmounts/restores the terminal.
// Run: node scripts/mutant.mjs test/props/mutants/B18-ctrlq-no-quit.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/keymap.ts", find: "  if (key.ctrl && lower === \"q\") {\n    return { kind: \"quit\" };\n  }", replace: "  if (false) {\n    return { kind: \"quit\" };\n  }" },
];
