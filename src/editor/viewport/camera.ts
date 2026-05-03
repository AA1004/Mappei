export type CameraState = {
  x: number;
  y: number;
  zoom: number;
};

export type MapCoordinate = {
  x: number;
  y: number;
};

export const MAP_WIDTH = 4096;
export const MAP_HEIGHT = 2048;
export const MAP_BACKGROUND_COLOR = "#6f8fb2";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const DEFAULT_CAMERA: CameraState = {
  x: 96,
  y: 96,
  zoom: 0.35,
};

export function clampZoom(nextZoom: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
}
