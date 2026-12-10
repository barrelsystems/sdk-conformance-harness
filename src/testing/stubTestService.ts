import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { referenceJitterFraction } from "../protocol/jitter.js";
import { TestServiceHttpApi } from "../protocol/testServiceApi.js";
import { CheckInResponse, type UpdateState } from "../protocol/wireContract.js";
import { serveHttpApiOnEphemeralPort } from "../fixtures/serveHttpApi.js";

interface AdapterInstance {
  readonly installationId: string;
  readonly checkInBaseUrl: string;
  readonly channel: string;
  readonly credential: string;
  state: UpdateState;
  activity: { checks: number; downloads: number; applies: number };
  readonly checkInInFlight: Ref.Ref<boolean>;
}

/** A minimal, real check-in implementation -- not a production adapter,
 * just enough to exercise this harness's own mock backend/signing/client
 * plumbing end-to-end in a test. */
const checkNow = Effect.fn("stubTestService.checkNow")(function* (adapter: AdapterInstance) {
  // No-overlap: a second attempt while one's already in flight is a
  // no-op, never a second concurrent request.
  const alreadyInFlight = yield* Ref.get(adapter.checkInInFlight);

  if (alreadyInFlight) return;

  yield* Ref.set(adapter.checkInInFlight, true);

  yield* Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const response = yield* client.execute(
      HttpClientRequest.post(`${adapter.checkInBaseUrl}/check-in`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${adapter.credential}`),
        HttpClientRequest.bodyJsonUnsafe({
          protocolVersion: 1,
          installationId: adapter.installationId,
          eventId: randomUUID(),
          checkedInAt: new Date().toISOString(),
          sdkVersion: "0.0.0",
          channel: adapter.channel,
          observedVersion: "0.0.0",
          platform: "test",
          arch: "test",
          osVersion: "test",
          attributes: {},
          bufferedFacts: [],
          checkInIntervalMs: 1_800_000,
          lifecycleState: adapter.state,
        }),
      ),
    );

    yield* Schema.decodeUnknownEffect(CheckInResponse)(yield* response.json);

    if (["idle", "failed", "update-cancelled"].includes(adapter.state.type))
      adapter.activity.checks++;
  }).pipe(
    // Fail-open: any failure here (network, decode, bad signature) leaves
    // `state` exactly as it was, never a crash or a surfaced error.
    Effect.timeout("10 seconds"),
    Effect.catchCause(() => Effect.void),
    Effect.ensuring(Ref.set(adapter.checkInInFlight, false)),
  );
});

/** Caller provides a `Scope` spanning however long this stub must stay
 * listening. `computeJitterFraction` defaults to the real reference
 * algorithm; tests pass a wrong one to prove drift gets caught. */
export function startStubTestService({
  computeJitterFraction = referenceJitterFraction,
  sdkName = "stub",
  credential = "test-service",
}: {
  computeJitterFraction?: (installationId: string) => number;
  sdkName?: string;
  credential?: string;
} = {}) {
  return Effect.gen(function* () {
    const adapters = yield* Ref.make<Map<string, AdapterInstance>>(new Map());

    const GroupLayer = HttpApiBuilder.group(TestServiceHttpApi, "testService", (handlers) =>
      handlers
        .handle("capabilities", () =>
          Effect.succeed({ sdkName, sdkVersion: "0.0.0", supportsCheckIn: true }),
        )
        .handle("createAdapter", ({ payload }) =>
          Effect.gen(function* () {
            const id = randomUUID();
            const checkInInFlight = yield* Ref.make(false);

            yield* Ref.update(adapters, (map) => {
              const next = new Map(map);

              next.set(id, {
                installationId: randomUUID(),
                checkInBaseUrl: payload.checkInBaseUrl,
                channel: payload.channel ?? "stable",
                credential,
                state: { type: "idle" },
                activity: { checks: 0, downloads: 0, applies: 0 },
                checkInInFlight,
              });

              return next;
            });

            return { id };
          }),
        )
        .handle("runCommand", ({ params, payload }) =>
          Effect.gen(function* () {
            const map = yield* Ref.get(adapters);
            const adapter = map.get(params.id);

            if (!adapter)
              return yield* Effect.die(
                new Error(`stub test service: unknown adapter ${params.id}`),
              );

            if (payload.command === "checkNow") {
              yield* checkNow(adapter).pipe(Effect.orDie);

              return { result: null };
            }

            if (payload.command === "getUpdaterActivity")
              return { result: { ...adapter.activity } };

            if (payload.command === "prepareAction") {
              adapter.state = {
                type: payload.stage === "pre-download" ? "available" : "downloaded",
              };

              return { result: null };
            }

            if (payload.command === "runAction") {
              if (payload.stage === "pre-download") adapter.activity.downloads++;
              else adapter.activity.applies++;

              return { result: { ...adapter.activity } };
            }

            if (payload.command === "getUpdateState") return { result: adapter.state };
            if (payload.command === "getLastUpdateError") return { result: null };

            return yield* Effect.die(
              new Error(`stub test service: unsupported command ${payload.command}`),
            );
          }).pipe(Effect.provide(FetchHttpClient.layer)),
        )
        .handle("destroyAdapter", ({ params }) =>
          Ref.update(adapters, (map) => {
            const next = new Map(map);

            next.delete(params.id);

            return next;
          }),
        )
        .handle("jitterFraction", ({ payload }) =>
          Effect.succeed({ fraction: computeJitterFraction(payload.installationId) }),
        ),
    );

    const routerLayer = HttpApiBuilder.layer(TestServiceHttpApi).pipe(
      Layer.provide(GroupLayer),
      HttpRouter.serve,
    );

    const port = yield* serveHttpApiOnEphemeralPort(routerLayer);

    return `http://localhost:${port}`;
  });
}
