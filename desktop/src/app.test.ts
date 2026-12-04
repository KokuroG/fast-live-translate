import { describe, expect, it } from "vitest";
import { createBackendApi } from "./api";

describe("createBackendApi", () => {
  it("constructs expected WebSocket URL from HTTP base URL", () => {
    const api = createBackendApi("http://127.0.0.1:18765");
    expect(api.buildWsUrl()).toBe("ws://127.0.0.1:18765/ws/live");
  });
});
