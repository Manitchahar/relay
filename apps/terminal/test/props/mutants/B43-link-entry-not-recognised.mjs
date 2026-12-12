// B43: the entry point is recognised by string path only, so starting through a link/symlink never runs the app (and --help with it).
// Run: node scripts/mutant.mjs test/props/mutants/B43-link-entry-not-recognised.mjs test/props/entry.prop.test.ts
export default [
  { file: "src/main.tsx", find: "    return realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url));", replace: "    return entry === fileURLToPath(import.meta.url);" },
];
