// Shared runner for the property tests. Each property guards a bug Relay really had; see README.md.
//
//   RELAY_PROP_RUNS=20   multiply every property's number of runs (soak)
//   RELAY_PROP_RUNS=0.25 a quarter of them: with scripts/mutants.mjs this exposes tests that rely on luck
//   RELAY_PROP_SEED=123  replay the seed a failure printed
//   RELAY_PROP_PATH=0:1  with the seed, go straight to the shrunk counterexample it printed
import fc from "fast-check";

const integer = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be an integer, got ${raw}`);
  return value;
};

const scale = (): number => {
  const raw = process.env.RELAY_PROP_RUNS;
  const value = raw === undefined || raw === "" ? 1 : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`RELAY_PROP_RUNS must be a positive number, got ${raw}`);
  return value;
};

/** fast-check options: `runs` is the default count, scaled and replayed through the environment. */
export function options<T = unknown>(runs = 100, extra: fc.Parameters<T> = {}): fc.Parameters<T> {
  const seed = integer("RELAY_PROP_SEED");
  const path = process.env.RELAY_PROP_PATH;
  return {
    ...extra,
    // Never fewer than the examples: fast-check counts them as runs.
    numRuns: Math.max(1, extra.examples?.length ?? 0, Math.ceil(runs * scale())),
    ...(seed === undefined ? {} : { seed }),
    ...(path ? { path } : {}),
  };
}

/**
 * Run a property until every counter in `seen` has been hit, so a check that the generator reaches the rare
 * cases does not depend on luck. A case it can never reach still ends after `batches` and fails that check.
 */
export async function covering(
  seen: Readonly<Record<string, number>>, property: () => Promise<void> | void, batches = 20,
): Promise<void> {
  const replay = integer("RELAY_PROP_SEED") !== undefined; // the same seed would only repeat the same cases
  const most = Math.ceil(batches / Math.min(1, scale())); // smaller batches, so more of them
  for (let batch = 0; batch < (replay ? 1 : most); batch += 1) {
    await property();
    if (Object.values(seen).every((count) => count > 0)) return;
  }
}

export { fc };
