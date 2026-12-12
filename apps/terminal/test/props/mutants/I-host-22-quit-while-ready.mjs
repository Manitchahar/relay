// I-host-22: quitting during the last readiness check still opens Relay.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-22-quit-while-ready.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "    });\n    if (launch.signal?.aborted) fail(\"Cancelled.\");\n  } catch", replace: "    });\n  } catch" },
];
