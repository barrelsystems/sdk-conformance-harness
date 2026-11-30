import { describe, expect, it } from "vitest";
import * as Schema from "effect/Schema";
import { BufferedFact } from "./wireContract.js";

const timestamps = {
  firstObservedAt: "2026-01-01T00:00:00Z",
  lastObservedAt: "2026-01-01T00:00:00Z",
  occurrenceCount: 1,
};

describe("target-version evidence", () => {
  it("retains discovery and target context on the following lifecycle fact", () => {
    const facts = [
      { ...timestamps, kind: "targetVersion", targetVersion: "2.0.0", channel: "beta" },
      {
        ...timestamps,
        kind: "lifecycleState",
        state: { type: "downloaded" },
        targetVersion: "2.0.0",
        channel: "beta",
      },
    ];

    expect(Schema.decodeUnknownSync(Schema.Array(BufferedFact))(facts)).toEqual(facts);
  });

  it("continues accepting facts from older SDKs", () => {
    const fact = { ...timestamps, kind: "lifecycleState", state: { type: "idle" } };

    expect(Schema.decodeUnknownSync(BufferedFact)(fact)).toEqual(fact);
  });
});
