import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import * as Effect from "effect/Effect";
import type { Scenario } from "../runner/scenario.js";
import { updaterActivity, withAdapter } from "../fixtures/adapterFixture.js";
import { waitForIdle } from "../fixtures/runtimeAssertions.js";

export const nativeActions: Scenario = {
  name: "native download and apply proceed without backend authorization",
  tier: 1,
  run: (context) =>
    withAdapter(context, (command) =>
      Effect.gen(function* () {
        yield* context.backend.setNextCheckInFailure({ shouldFail: true });

        for (const stage of ["pre-download", "pre-apply"] as const) {
          yield* command({ command: "prepareAction", stage });
          const before = yield* updaterActivity(command);

          yield* command({ command: "runAction", stage }).pipe(Effect.timeout("15 seconds"));
          const after = yield* updaterActivity(command);
          const field = stage === "pre-download" ? "downloads" : "applies";

          strictEqual(after[field], before[field] + 1);
        }
      }),
    ),
};

export const applyingStateSync: Scenario = {
  name: "native apply awaits its applying check-in during a state-sync burst and an active heartbeat",
  tier: 1,
  run: (context) =>
    withAdapter(
      context,
      (command) =>
        Effect.gen(function* () {
          yield* context.backend.setNextResponse({ protocolVersion: 1 });
          yield* command({ command: "checkNow" });
          yield* command({ command: "prepareAction", stage: "pre-apply" });
          yield* waitForIdle(command);

          yield* context.backend.setNextCheckInDelay("800 millis");
          const count = (yield* context.backend.receivedCheckIns()).length;

          yield* command({ command: "triggerLifecycle", event: "foreground" });

          for (let attempt = 0; attempt < 200; attempt++) {
            if ((yield* context.backend.receivedCheckIns()).length > count) break;

            yield* Effect.sleep("20 millis");
          }

          strictEqual((yield* context.backend.receivedCheckIns()).length, count + 1);
          const before = yield* updaterActivity(command);

          yield* Effect.all(
            [
              command({ command: "runAction", stage: "pre-apply" }),
              Effect.gen(function* () {
                yield* Effect.sleep("300 millis");
                deepStrictEqual(yield* updaterActivity(command), before);
              }),
            ],
            { concurrency: "unbounded" },
          );

          strictEqual((yield* updaterActivity(command)).applies, before.applies + 1);

          ok(
            (yield* context.backend.receivedCheckIns()).some(
              (request) => request.lifecycleState.type === "applying",
            ),
          );
        }),
      { lifecycle: true },
    ),
};
