import * as Effect from "effect/Effect";
import { withAdapter } from "../fixtures/adapterFixture.js";
import type { Scenario } from "../runner/scenario.js";

/** An acknowledged check-in preserves idle state and reports both default and verbatim channel keys. */
export const happyPathCheckIn: Scenario = {
  name: "an acknowledged check-in leaves the adapter idle",
  tier: 1,
  run: (context) =>
    Effect.gen(function* () {
      const { backend } = context;

      for (const channel of [undefined, "Beta / Custom", ""]) {
        yield* backend.setNextResponse({ protocolVersion: 1 });

        yield* withAdapter(
          context,
          (command) =>
            Effect.gen(function* () {
              yield* command({ command: "checkNow" });
              const checkIns = yield* backend.receivedCheckIns();
              const latest = checkIns[checkIns.length - 1];

              const expectedChannel = channel ?? "stable";

              if (latest?.channel !== expectedChannel) {
                return yield* Effect.die(
                  new Error(
                    `expected channel ${JSON.stringify(expectedChannel)}, got ${JSON.stringify(latest?.channel)}`,
                  ),
                );
              }

              const state = { result: yield* command({ command: "getUpdateState" }) };

              if (
                typeof state.result !== "object" ||
                state.result === null ||
                (state.result as { type?: unknown }).type !== "idle"
              ) {
                return yield* Effect.die(
                  new Error(
                    `expected adapter state "idle" after a check-in acknowledgement, got ${JSON.stringify(state.result)}`,
                  ),
                );
              }
            }),
          channel === undefined ? {} : { channel },
        );
      }
    }),
};
