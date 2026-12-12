// I-parity-4: a native slash command is steered into the running turn instead of queued.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-4-slash-steered.mjs test/props/parity.invariants.test.ts
export default [
  {
    file: "src/turns.ts",
    find: `          dispatchMode = isSlashCommand({ text: input.text, attachments: [] })
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId };`,
    replace: `          dispatchMode = { type: "steer_active", targetRunId };`,
  },
];
