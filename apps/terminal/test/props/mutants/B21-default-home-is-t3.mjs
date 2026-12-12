// B21: the default Relay home is the user's ~/.t3 directory.
// Run: node scripts/mutant.mjs test/props/mutants/B21-default-home-is-t3.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "    return p.join(absolute(env.LOCALAPPDATA) ?? p.join(homedir, \"AppData\", \"Local\"), \"relay\", \"t3\");", replace: "    return p.join(homedir, \".t3\");" },
];
