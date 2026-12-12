// When create settles after the user typed a second message, the first text is written back over the new slot's draft.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-8-created-draft-to-new-key.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "} else if (mine.left) drafts.set(id, mine.left);",
  replace: "} else if (mine.left) drafts.set(o.key, mine.left);",
}];
