# Properties and invariants

Two promises live here:

1. **Every bug Relay has had is a property test**, not one example. Rules `B1`, `B2`, … in `*.prop.test.ts`.
2. **Every implicit invariant is written down and either proved or disproved.** Rules `I-<area>-<n>` in
   `*.invariants.test.ts`, with one ledger per area in [`ledger/`](ledger/).

An implicit invariant is something the code relies on but nobody wrote down or enforced: an ordering, "this is
never undefined here", "these two fields change together", "this is called once", "this number never exceeds that".

## What counts as evidence

Use the strongest status that is true, and no stronger.

| Status | Meaning |
| --- | --- |
| `PROVED` | Checked against the **real code** over its complete input space, or over every reachable state (`explore` returned `closed: true` and the test asserts it). A short written argument must say why the enumerated space is the whole space, including why the state key leaves nothing out. |
| `PROVED BY TYPE` | The compiler rejects every violation, with no cast or `any` on the path. |
| `BOUNDED` | Every case up to a stated bound was checked, e.g. all 7-key sequences over 9 keys. Say the bound. |
| `TESTED` | Random sampling only. Say the number of runs and why enumeration was not practical. |
| `COUNTEREXAMPLE` | It is false. Give the shortest input that breaks it and what the user would see. |
| `FIXED` | It was a counterexample; the code was changed and the same test now passes. |

A model written by hand proves things about the model. If one is used, the same actions must also be run through
the real code and compared, otherwise the status is `TESTED` at most.

## Rules for a test

- It must be able to fail. Put a realistic bug back with `node scripts/mutant.mjs` and record that it was
  `MUTANT CAUGHT by:` the rule you meant. `INVALID RUN` proves nothing. `SURVIVED` means the test is too weak.
- Expected results come from the specification, never from a copy of the implementation.
- Rare cases that matter are mandatory examples on every run. Never assert that a random run happened to hit one.
- No fixed sleeps or tight deadlines: CI machines are slow. Inject a clock or wait for a condition.
- No network, no real agents, no real home folders. Temporary folders only, removed afterwards.
- A test that shows an unfixed bug stays in the file as `test(name, { todo: "I-…: what is wrong" }, …)`, so the suite
  stays green and the bug stays visible.
- Keep one file under about 20 seconds on a laptop.

`node scripts/mutants.mjs` puts every stored bug back and runs its own test. It first checks once per test file that
the unmodified code passes. Add `--isolated` to check that again before every bug, with only that bug's tests; use it
for a final proof or after changing a test file. `mutants.test.ts`
checks on every test run that each stored bug still fits the source; when it fails, move the bug to the new code.

Tools: `support.ts` (fast-check runner; `RELAY_PROP_RUNS`, `RELAY_PROP_SEED`, `RELAY_PROP_PATH`) and `model.ts`
(`words`, `explore`).

## Ledger format

`ledger/<area>.md`, one row per invariant, most important first:

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-turns-1 | One plain sentence. | `turns.ts` `functionName` | PROVED | Test name; size of the space; mutants caught |

Below the table: the written arguments for each `PROVED`, then counterexamples with reproduction, then what was not
covered and why.
