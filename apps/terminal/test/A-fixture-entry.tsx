// Build fixture for test/A-build.test.ts: exercises the proven private session import, public
// package exports and Ink through the bundle without contacting a server.
import { Effect } from "effect";
import * as Socket from "effect/socket/Socket";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { applyThreadStreamItem, initialThreadStreamState } from "@t3tools/client-runtime/state/thread-stream";
import { make } from "../.t3src/packages/client-runtime/src/rpc/session.ts";
import { Text, renderToString } from "ink";

const ui = renderToString(<Text>relay-ok</Text>, { columns: 46 });
const factory = await Effect.runPromise(Effect.scoped(Effect.map(make({ omitKeybindings: true, usageLimitSources: true }), (f) => typeof f.connect)).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal)));
console.log(JSON.stringify({
  make: typeof make, connect: factory, target: typeof PrimaryConnectionTarget,
  reducer: typeof applyThreadStreamItem, initial: initialThreadStreamState !== undefined, ui,
}));
