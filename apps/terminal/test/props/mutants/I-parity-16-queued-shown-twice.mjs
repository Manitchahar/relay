// I-parity-16: a queued message is shown as sent and as queued.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-16-queued-shown-twice.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    if (item.type === \"user_message\" && item.inputIntent === \"queued_turn\" && item.status === \"pending\") continue; // see queuedLines\n", replace: "" },
];
