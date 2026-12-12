// respond() marks the request answered before the in-flight check inside mutate(), so a blocked answer hides the request forever.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-16-respond-inflight-poison.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "    if (inflight) { notice = \"Still sending; wait\"; return; }\n    responded.set(requestId, threadId);",
  replace: "    responded.set(requestId, threadId);",
}];
