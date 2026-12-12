// B41: a native slash command submitted as steer is steered into the running turn instead of queued.
// Run: node scripts/mutant.mjs test/props/mutants/B41-slash-steered.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "          dispatchMode = isSlashCommand({ text: input.text, attachments: [] })\n            ? { type: \"queue_after_active\" }\n            : { type: \"steer_active\", targetRunId };", replace: "          dispatchMode = { type: \"steer_active\", targetRunId };" },
];
