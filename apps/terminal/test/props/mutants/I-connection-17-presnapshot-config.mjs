// settingsUpdated materializes a config before any snapshot, so a partial config becomes the current one.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-17-presnapshot-config.mjs test/props/check-controller.test.ts
export default [{
  file: "src/t3/reducers.ts",
  find: "return current === undefined ? current : { ...current, settings: event.payload.settings };",
  replace: "return { ...current, settings: event.payload.settings };",
}];
