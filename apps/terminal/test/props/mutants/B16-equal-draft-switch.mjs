// B16: thread switches are detected by draft text only, so equal drafts keep the old thread's history/cursor state (pre-7118d26).
// Run: node scripts/mutant.mjs test/props/mutants/B16-equal-draft-switch.mjs test/props/input.prop.test.ts
export default [
  { file: "src/ui/index.tsx", find: "const isExternalDraftChange = view.draftKey !== draftKeyRef.current || view.draft !== expectedDraftRef.current;", replace: "const isExternalDraftChange = view.draft !== expectedDraftRef.current;" },
  { file: "src/ui/index.tsx", find: "    if (view.draftKey !== draftKeyRef.current || view.draft !== expectedDraftRef.current) {", replace: "    if (view.draft !== expectedDraftRef.current) {" },
  { file: "src/ui/index.tsx", find: "    if (draftKey === draftKeyRef.current && draft === expectedDraftRef.current) return;", replace: "    if (draft === expectedDraftRef.current) return;" },
];
