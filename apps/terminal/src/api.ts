import type {
  ExecutionEnvironmentDescriptor, ModelSelection, OrchestrationV2Command,
  OrchestrationV2ShellSnapshot, OrchestrationV2ThreadProjection, ServerConfig,
} from "@t3tools/contracts";

// B: src/host.ts exports openHost(options: HostOptions): Promise<Host>.
export interface HostOptions { cwd: string; home?: string; bin?: string; start?: boolean }
export interface Host {
  readonly owned: boolean;
  // Refresh descriptor and obtain a single-use socket URL per connection.
  prepare(): Promise<{ descriptor: ExecutionEnvironmentDescriptor; httpBaseUrl: string; socketUrl: string }>;
  close(): Promise<void>;
}

// C: src/t3/index.ts exports connect(host: Host): Promise<Engine>.
export interface Snapshot {
  connection: "connecting" | "ready" | "disconnected";
  error?: string;
  config?: ServerConfig;
  shell?: OrchestrationV2ShellSnapshot;
  projection?: OrchestrationV2ThreadProjection;
}
export interface Engine {
  subscribe(listener: (state: Snapshot) => void): () => void; // emit current immediately
  select(threadId: string | null): void;
  dispatch(command: OrchestrationV2Command): Promise<void>;
  close(): Promise<void>; // caller closes Host separately
}

// D: src/turns.ts exports describe(snapshot: Snapshot): Data,
// command(input: Mutation): OrchestrationV2Command, localAction(text: string): LocalAction,
// needsHandoff(snapshot: Snapshot, to: ModelSelection): boolean.
export interface Project { id: string; title: string; path: string }
export interface Thread { id: string; projectId: string; title: string; status: string }
export interface Harness {
  id: string; label: string; models: ModelSelection[];
  usage?: string;   // human text, explicit about used vs left, e.g. "session 100% used · weekly 16% used"
  limited?: boolean; // true only when T3 reports this instance at a usage limit
  resets?: string;   // human local time of the next reset, e.g. "resets 6:56 AM" or "resets Sat 7:30 AM"
}
export interface Line { role: "user" | "assistant" | "system" | "tool"; text: string; label?: string }
export interface RequestCard { id: string; title: string; detail: string; canDecide: boolean }
export interface Data {
  projects: Project[]; threads: Thread[]; harnesses: Harness[];
  threadId?: string; selection?: ModelSelection; lines: Line[]; requests: RequestCard[];
  mode?: string; plan: boolean; activeRunId?: string; canSteer: boolean;
  limited: boolean; recovery?: string;
  closed?: "archived" | "deleted"; // T3 takes no messages for such a thread
}
export type LocalAction = "send" | "threads" | "new" | "models" | "usage" | "plan" |
  "default" | "stop" | "help" | "quit" | "actions" | "requests" | "unsupported";
export type Mutation = { threadId: string } & (
  | { type: "create"; projectId: string; selection: ModelSelection; title: string }
  | { type: "send"; text: string; selection: ModelSelection; delivery: "start" | "queue" | "steer"; runId?: string }
  | { type: "interrupt"; runId: string }
  | { type: "respond"; requestId: string; allow: boolean }
  | { type: "mode"; plan: boolean }
);

// E: src/controller.ts exports createController(engine: Engine, cwd: string): Controller.
export interface Dialog {
  title: string; detail?: string;
  items: { id: string; label: string; hint?: string }[];
  kind?: "picker" | "decision" | "confirm" | "help"; // help: detail only, items may be empty
  focus?: number;   // index of the initially focused item (default 0)
}
export interface View {
  draftKey?: string; // Stable across title and transcript updates, unique per draft.
  project: string; thread: string; status: string; mode: string;
  harnesses: { id: string; label: string; limited?: boolean; usage?: string; resets?: string }[];
  selected?: string; model?: string;
  lines: Line[]; draft: string; dialog?: Dialog; notice?: string; busy: boolean;
  pending?: number; // decidable requests awaiting the user; the UI shows how to answer them
}
export type Intent =
  | { type: "draft"; text: string } | { type: "cycle"; step: 1 | -1 }
  | { type: "choose"; id: string }
  | { type: "submit" | "back" | "threads" | "actions" | "stop" | "new" | "requests" | "quit" | "help" };
// "stop" comes from Esc and is armed: the first press only warns, a second within 1.5 s interrupts.
// ":stop" typed in the composer interrupts at once.
export interface Controller {
  getView(): View; // stable identity until next notification
  subscribe(listener: () => void): () => void;
  act(intent: Intent): void;
  onQuit(listener: () => void): () => void;
  dispose(): void;
}
// F: src/ui/index.tsx exports Terminal({ controller }: { controller: Controller }).
// G: src/demo.ts exports createDemo(cwd: string): Engine. src/main.tsx owns cleanup.
