// B12: send() never sets the in-flight flag, so its own and submit()'s guards never block a repeated Enter and the message is sent twice.
// Run: node scripts/mutant.mjs test/props/mutants/B12-second-send-while-inflight.mjs test/props/controller.prop.test.ts
export default [
  { file: "src/controller.ts", find: "    inflight = true; notice = undefined;", replace: "    notice = undefined;" },
];
