// B2: a selection made while connecting is never subscribed once ready.
// Run: node scripts/mutant.mjs test/props/mutants/B2-select-while-connecting-lost.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "        if (ctx.subscribedEpoch !== selectionEpoch) {\n          startThreadSubscription(ctx, selectedThreadId, selectionEpoch);\n        }\n", replace: "" },
];
