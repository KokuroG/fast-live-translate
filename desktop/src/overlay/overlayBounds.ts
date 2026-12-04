/** 悬浮窗位置与尺寸边界计算工具模块。 */

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const OVERLAY_MIN_WIDTH = 360;
export const OVERLAY_MIN_HEIGHT = 150;

/**
 * 根据拖动位移计算新的悬浮窗位置坐标。
 *
 * @param startBounds 拖动开始时的窗口矩形。
 * @param deltaX 指针水平位移（像素）。
 * @param deltaY 指针垂直位移（像素）。
 * @param clampToViewport 是否将坐标约束在非负可视区域内。
 * @param viewportWidth 可选视口宽度限制。
 * @param viewportHeight 可选视口高度限制。
 * @returns 更新后的窗口矩形。
 */
export function computeDraggedBounds(
  startBounds: OverlayRect,
  deltaX: number,
  deltaY: number,
  clampToViewport = false,
  viewportWidth?: number,
  viewportHeight?: number,
): OverlayRect {
  let nextX = Math.round(startBounds.x + deltaX);
  let nextY = Math.round(startBounds.y + deltaY);

  if (clampToViewport) {
    nextX = Math.max(0, nextX);
    nextY = Math.max(0, nextY);
    if (typeof viewportWidth === "number") {
      nextX = Math.min(Math.max(0, viewportWidth - startBounds.width), nextX);
    }
    if (typeof viewportHeight === "number") {
      nextY = Math.min(Math.max(0, viewportHeight - startBounds.height), nextY);
    }
  }

  return {
    x: nextX,
    y: nextY,
    width: startBounds.width,
    height: startBounds.height,
  };
}

/**
 * 根据缩放方向与指针位移计算新的悬浮窗位置及尺寸，并保证不小于最小宽高。
 *
 * @param startBounds 缩放开始时的窗口矩形。
 * @param direction 缩放方向标识（八个方向之一）。
 * @param deltaX 指针水平位移（像素）。
 * @param deltaY 指针垂直位移（像素）。
 * @param minWidth 允许的最小宽度（像素）。
 * @param minHeight 允许的最小高度（像素）。
 * @returns 满足最小尺寸约束后的新窗口矩形。
 */
export function computeResizedBounds(
  startBounds: OverlayRect,
  direction: ResizeDirection,
  deltaX: number,
  deltaY: number,
  minWidth = OVERLAY_MIN_WIDTH,
  minHeight = OVERLAY_MIN_HEIGHT,
): OverlayRect {
  let { x, y, width, height } = startBounds;

  if (direction.includes("e")) {
    width = Math.max(minWidth, Math.round(startBounds.width + deltaX));
  }
  if (direction.includes("s")) {
    height = Math.max(minHeight, Math.round(startBounds.height + deltaY));
  }
  if (direction.includes("w")) {
    const rawWidth = Math.round(startBounds.width - deltaX);
    width = Math.max(minWidth, rawWidth);
    x = Math.round(startBounds.x + (startBounds.width - width));
  }
  if (direction.includes("n")) {
    const rawHeight = Math.round(startBounds.height - deltaY);
    height = Math.max(minHeight, rawHeight);
    y = Math.round(startBounds.y + (startBounds.height - height));
  }

  return { x, y, width, height };
}
