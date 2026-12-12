// B85: the orchestration protocol compatibility check is removed, so an incompatible server is connected to (and retried) instead of refused at once.
// Run: node scripts/mutant.mjs test/props/mutants/B85-protocol-check-removed.mjs test/props/history.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "      const compatError = orchestrationProtocolCompatibilityError(prepared.descriptor);\n      if (compatError !== null) {\n        return yield* Effect.fail(new BlockedConnectionError(formatError(compatError)));\n      }", replace: "      // protocol compatibility check removed" },
];
