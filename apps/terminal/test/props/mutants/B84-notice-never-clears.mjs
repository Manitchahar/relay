// B84: act() no longer clears the current notice, so a stale notice survives later intents.
// Run: node scripts/mutant.mjs test/props/mutants/B84-notice-never-clears.mjs test/props/history.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    notice = undefined; // a notice lasts until the next intent", replace: "    // notice clearing removed" },
];
