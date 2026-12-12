// B22: Copilot seeding replaces the whole settings file instead of merging into it.
// Run: node scripts/mutant.mjs test/props/mutants/B22-settings-overwritten.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "  const next = { ...settings, providerInstances: { ...instances, copilot: copilotInstance(copilot) } };", replace: "  const next = { providerInstances: { copilot: copilotInstance(copilot) } };" },
];
