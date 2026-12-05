import { describe, it, expect } from "vitest";
import { hasRegisteredUnsavedWork } from "./unsavedInput";
import { resetOutgoing, sendOutgoing } from "./outbox";

describe("sendOutgoing", () => {
  it("a queued message holds off the automatic reload until the server has it, and a failed one keeps holding it off", async () => {
    resetOutgoing();
    let deliver: () => void = () => {};
    sendOutgoing(
      "m1",
      { text: "在路上", files: [], payload: null },
      { deliver: () => new Promise<void>((resolve) => (deliver = resolve)) },
    );
    expect(hasRegisteredUnsavedWork()).toBe(true);
    deliver();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hasRegisteredUnsavedWork()).toBe(false);

    sendOutgoing(
      "m1",
      { text: "送不出去", files: [], payload: null },
      { deliver: () => Promise.reject(new Error("offline")) },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hasRegisteredUnsavedWork()).toBe(true);
  });
});
