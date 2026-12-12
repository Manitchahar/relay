// Exhaustive checking for the invariants in README.md. Property tests sample; these enumerate.
//
//   words(alphabet, n)   every sequence over a finite alphabet, up to length n
//   explore(...)         every state reachable from `initial`, breadth first, so a counterexample is
//                        always a shortest one. `closed` says whether the whole space was covered.

/** Every sequence over `alphabet` with length 0..maxLength, shortest first. */
export function* words<T>(alphabet: readonly T[], maxLength: number): Generator<readonly T[]> {
  let level: (readonly T[])[] = [[]];
  for (let length = 0; ; length += 1) {
    yield* level;
    if (length === maxLength) return;
    level = level.flatMap((word) => alphabet.map((letter) => [...word, letter]));
  }
}

export interface Exploration<S, A> {
  initial: readonly S[];
  /** Actions enabled in a state. An empty list is a terminal state. */
  actions: (state: S) => readonly A[];
  /** Must not change `state`: it is reused for the other actions. */
  step: (state: S, action: A) => S;
  /**
   * Identifies a state. Two states with equal keys are explored once, so everything that can affect
   * a later step or check must be in the key. Leaving something out makes the result unsound.
   */
  key: (state: S) => string;
  /** Throws when the state, or the step that led to it, breaks an invariant. */
  check: (state: S, via?: { from: S; action: A }) => void;
  /** Stop after this many steps. Without it, exploration runs until no new state appears. */
  maxDepth?: number;
  /** Guard against an unbounded space; reaching it is an error, never a silent pass. */
  maxStates?: number;
  show?: (action: A) => string;
}

export interface Explored {
  states: number;
  steps: number;
  depth: number;
  /** True when every reachable state was expanded: the invariant holds for runs of any length. */
  closed: boolean;
}

export function explore<S, A>(model: Exploration<S, A>): Explored {
  const { actions, step, key, check, maxDepth = Infinity, maxStates = 1_000_000 } = model;
  const show = model.show ?? ((action: A) => JSON.stringify(action));
  type Node = { state: S; parent?: Node; action?: A };
  const trace = (node: Node | undefined): string => {
    const path: string[] = [];
    for (let at = node; at?.parent; at = at.parent) path.unshift(show(at.action as A));
    return path.length === 0 ? "(initial state)" : path.join(" -> ");
  };
  const guard = (node: Node, run: () => void): void => {
    try { run(); } catch (cause) {
      const why = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`counterexample: ${trace(node)}\n${why}`, { cause });
    }
  };

  const seen = new Set<string>();
  let frontier: Node[] = [];
  let steps = 0;
  let depth = 0;
  const visit = (node: Node, next: Node[]): void => {
    const id = key(node.state);
    if (seen.has(id)) return;
    if (seen.size >= maxStates) throw new Error(`more than ${maxStates} states; the space is not bounded as expected`);
    seen.add(id);
    next.push(node);
  };
  for (const state of model.initial) {
    const node: Node = { state };
    guard(node, () => check(state));
    visit(node, frontier);
  }
  if (frontier.length === 0) throw new Error("no initial state: an empty exploration proves nothing");
  while (frontier.length > 0 && depth < maxDepth) {
    const next: Node[] = [];
    for (const parent of frontier) {
      for (const action of actions(parent.state)) {
        steps += 1;
        const node: Node = { state: parent.state, parent, action };
        guard(node, () => {
          node.state = step(parent.state, action);
          // Checked on every step, not only on new states: an invariant may be about the step itself.
          check(node.state, { from: parent.state, action });
        });
        visit(node, next);
      }
    }
    frontier = next;
    if (next.length > 0) depth += 1;
  }
  // States left at the depth limit are only a frontier if they could still move.
  return { states: seen.size, steps, depth, closed: frontier.every((node) => actions(node.state).length === 0) };
}
