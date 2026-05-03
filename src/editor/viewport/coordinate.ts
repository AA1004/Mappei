import type { CameraState, MapCoordinate } from "./camera";

export function screenToMapCoordinate(
  screenX: number,
  screenY: number,
  camera: CameraState,
): MapCoordinate {
  return {
    x: (screenX - camera.x) / camera.zoom,
    y: (screenY - camera.y) / camera.zoom,
  };
}

export function mapToScreenCoordinate(
  mapX: number,
  mapY: number,
  camera: CameraState,
): MapCoordinate {
  return {
    x: mapX * camera.zoom + camera.x,
    y: mapY * camera.zoom + camera.y,
  };
}
