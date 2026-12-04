import { describe, expect, it } from "vitest";
import { createBackendApi } from "./api";
import { computeDraggedBounds, computeResizedBounds } from "./overlay/overlayBounds";

describe("createBackendApi", () => {
  it("constructs expected WebSocket URL from HTTP base URL", () => {
    const api = createBackendApi("http://127.0.0.1:18765");
    expect(api.buildWsUrl()).toBe("ws://127.0.0.1:18765/ws/live");
  });
});

describe("overlayBounds", () => {
  const start = { x: 100, y: 200, width: 780, height: 240 };

  it("computes dragged bounds and clamps inside viewport when requested", () => {
    expect(computeDraggedBounds(start, 40, -30)).toEqual({
      x: 140,
      y: 170,
      width: 780,
      height: 240,
    });
    expect(computeDraggedBounds(start, -500, -500, true, 1280, 800)).toEqual({
      x: 0,
      y: 0,
      width: 780,
      height: 240,
    });
  });

  it("computes resized bounds respecting minimum width and height", () => {
    expect(computeResizedBounds(start, "se", 120, 80)).toEqual({
      x: 100,
      y: 200,
      width: 900,
      height: 320,
    });
    expect(computeResizedBounds(start, "nw", 1000, 1000)).toEqual({
      x: 520,
      y: 290,
      width: 360,
      height: 150,
    });
  });
});
