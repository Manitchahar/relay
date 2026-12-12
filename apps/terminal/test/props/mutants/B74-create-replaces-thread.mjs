// B74: creating a thread with an id in use silently destroys that chat.
// Run: node scripts/mutant.mjs test/props/mutants/B74-create-replaces-thread.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "        if (threads.has(command.threadId)) throw new Error(`demo: thread ${command.threadId} already exists`);\n", replace: "" },
];
