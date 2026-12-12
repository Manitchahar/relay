// The F1/F2 raw regexes accept only modifier 1 or 5, so Shift/Super/Hyper F-keys stop opening help and threads.
// Run: node scripts/mutant.mjs test/props/mutants/I-input-9-f1-f2-modifier-narrowed.mjs test/props/check-controller.test.ts
export default [
  {
    file: "src/ui/keymap.ts",
    find: "const F1_RAW_RE = /^\\x1b(?:OP|\\[P|\\[11~|\\[\\[A|\\[1;\\d+(?::[12])?P|\\[11;\\d+(?::[12])?~)$/;",
    replace: "const F1_RAW_RE = /^\\x1b(?:OP|\\[P|\\[11~|\\[\\[A|\\[1;(?:1|5)(?::[12])?P|\\[11;(?:1|5)(?::[12])?~)$/;",
  },
  {
    file: "src/ui/keymap.ts",
    find: "const F2_RAW_RE = /^\\x1b(?:OQ|\\[Q|\\[12~|\\[\\[B|\\[1;\\d+(?::[12])?Q|\\[12;\\d+(?::[12])?~)$/;",
    replace: "const F2_RAW_RE = /^\\x1b(?:OQ|\\[Q|\\[12~|\\[\\[B|\\[1;(?:1|5)(?::[12])?Q|\\[12;(?:1|5)(?::[12])?~)$/;",
  },
];
