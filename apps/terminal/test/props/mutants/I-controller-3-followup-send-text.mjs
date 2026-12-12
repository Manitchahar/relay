// The send after create sends the truncated title instead of the exact submitted text.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-3-followup-send-text.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "type: \"send\", threadId: tid, text: o.text, selection: o.selection, delivery: o.delivery,",
  replace: "type: \"send\", threadId: tid, text: title, selection: o.selection, delivery: o.delivery,",
}];
