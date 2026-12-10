import { waitForIdle } from "../fixtures/runtimeAssertions.js";
import { deepStrictEqual, strictEqual, ok } from "node:assert/strict";
import * as Effect from "effect/Effect";
import { startCheckInFaultProxy, type CheckInFault } from "../fixtures/checkInFaultProxy.js";
import type { Scenario } from "../runner/scenario.js";
import { updaterActivity, withAdapter } from "../fixtures/adapterFixture.js";

function failOpenScenario(options: { name: string; fault: CheckInFault }): Scenario {
  return {
    name: options.name,
    tier: 1,
    run: (context) =>
      Effect.gen(function* () {
        const proxy = yield* startCheckInFaultProxy(context.backend.baseUrl);

        yield* context.backend.setNextResponse({ protocolVersion: 1 });
        yield* withAdapter(
          context,
          (command) =>
            Effect.gen(function* () {
              yield* command({ command: "checkNow" });
              yield* waitForIdle(command);
              yield* command({ command: "prepareUpdaterFailure" });
              yield* command({ command: "prepareAction", stage: "pre-download" });
              yield* waitForIdle(command);
              const state = yield* command({ command: "getUpdateState" });
              const lastError = yield* command({ command: "getLastUpdateError" });

              ok(lastError, "fixture must establish a classified updater error");
              const activity = yield* updaterActivity(command);
              const before = yield* proxy.attempts();

              yield* proxy.setFault(options.fault);
              yield* command({ command: "checkNow" }).pipe(Effect.timeout("13 seconds"));
              yield* waitForIdle(command);
              deepStrictEqual(yield* command({ command: "getUpdateState" }), state);
              deepStrictEqual(yield* command({ command: "getLastUpdateError" }), lastError);
              deepStrictEqual(yield* updaterActivity(command), activity);
              const attempts = yield* proxy.attempts();

              strictEqual(attempts, before + (options.fault === "unreachable" ? 0 : 1));
              yield* Effect.sleep("300 millis");
              strictEqual(
                yield* proxy.attempts(),
                attempts,
                "failure must not start its own retry loop",
              );

              yield* proxy.setFault("none");
              yield* command({ command: "triggerLifecycle", event: "foreground" });
              yield* waitForIdle(command);
              strictEqual(yield* proxy.attempts(), attempts + 1);
              deepStrictEqual(yield* command({ command: "getUpdateState" }), state);
              deepStrictEqual(yield* command({ command: "getLastUpdateError" }), lastError);

              for (const stage of ["pre-download", "pre-apply"] as const) {
                yield* command({ command: "prepareAction", stage });
                const beforeAction = yield* updaterActivity(command);

                yield* command({ command: "runAction", stage });
                const field = stage === "pre-download" ? "downloads" : "applies";
                const afterAction = yield* updaterActivity(command);

                strictEqual(afterAction[field], beforeAction[field] + 1);
              }
            }),
          { checkInBaseUrl: proxy.baseUrl, lifecycle: true },
        );
      }).pipe(Effect.scoped),
  };
}

export const failOpenScenarios = [
  failOpenScenario({
    name: "a connection reset preserves SDK state and the next lifecycle tick recovers",
    fault: "disconnect",
  }),
  failOpenScenario({
    name: "a non-2xx response preserves SDK state and the next lifecycle tick recovers",
    fault: "http-error",
  }),
  failOpenScenario({
    name: "an unreachable backend preserves SDK state and the next lifecycle tick recovers",
    fault: "unreachable",
  }),
];
