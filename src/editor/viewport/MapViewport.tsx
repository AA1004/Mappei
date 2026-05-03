import { useEffect, useRef } from "react";
import type {
  SourceRole,
  LayerState,
  MapViewMode,
  Nation,
  PlacementKind,
  Province,
  ResourcePoint,
  SelectionState,
  Settlement,
  SourceFeature,
  SourceLayer,
  StrategicPoint,
} from "../data/mapTypes";
import { GAME_LAYER_IDS, REFERENCE_LAYER_IDS } from "../data/mapTypes";
import type { CameraState, MapCoordinate } from "./camera";
import { clampZoom } from "./camera";
import { mapToScreenCoordinate, screenToMapCoordinate } from "./coordinate";

type Props = {
  mapWidth: number;
  mapHeight: number;
  backgroundColor: string;
  camera: CameraState;
  viewMode: MapViewMode;
  activeTool: "select" | "draw" | "point";
  drawTarget: SourceRole | "province";
  activePlacementKind: PlacementKind;
  selection: SelectionState;
  layerStates: LayerState[];
  sourceCoastlines: SourceLayer[];
  sourceRivers: SourceLayer[];
  sourceBorders: SourceLayer[];
  provinces: Province[];
  nations: Nation[];
  settlements: Settlement[];
  resources: ResourcePoint[];
  strategicPoints: StrategicPoint[];
  draftProvincePoints: MapCoordinate[];
  onPointerMapMove: (coordinate: MapCoordinate) => void;
  onCameraChange: (camera: CameraState) => void;
  onSelectionChange: (selection: SelectionState) => void;
  onStartDrawStroke: (
    coordinate: MapCoordinate,
    continuation: { role: SourceRole; layerId: string; featureId: string; attachTo: "start" | "end" } | null,
  ) => void;
  onAppendDraftProvinceVertex: (coordinate: MapCoordinate) => void;
  onFinalizeProvince: () => void;
  onCreatePlacement: (coordinate: MapCoordinate) => void;
  onMovePointEntity: (selection: SelectionState, coordinate: MapCoordinate) => void;
  onMoveProvinceVertex: (provinceId: string, vertexIndex: number, coordinate: MapCoordinate) => void;
  onMoveSourceFeatureVertex: (
    role: SourceRole,
    layerId: string,
    featureId: string,
    vertexIndex: number,
    coordinate: MapCoordinate,
  ) => void;
  onInsertSourceFeatureVertex: (
    role: SourceRole,
    layerId: string,
    featureId: string,
    segmentIndex: number,
    vertexIndex: number,
    coordinate: MapCoordinate,
  ) => void;
};

type RenderPoint = {
  id: string;
  kind: SelectionState["kind"];
  position: MapCoordinate;
};

const pointInPolygon = (point: MapCoordinate, polygon: MapCoordinate[]) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / ((yj - yi) || 1e-9) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
};

const distanceToSegment = (point: MapCoordinate, start: MapCoordinate, end: MapCoordinate) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)));
  const px = start.x + t * dx;
  const py = start.y + t * dy;
  return Math.hypot(point.x - px, point.y - py);
};

const parseHexColor = (value: string, fallback: string) =>
  /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim() : fallback;

const centroidOfPolygon = (polygon: MapCoordinate[]) => {
  if (polygon.length === 0) return { x: 0, y: 0 };
  const sum = polygon.reduce(
    (acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }),
    { x: 0, y: 0 },
  );
  return { x: sum.x / polygon.length, y: sum.y / polygon.length };
};
const sampleDistanceForDraw = (zoom: number, target: SourceRole | "province") => {
  const base =
    target === "river" ? 10 :
    target === "coastline" ? 14 :
    target === "border" ? 12 :
    18;
  return base / Math.max(zoom, 0.25);
};
const SEA_COLOR = "#6f8fb2";
const LAND_COLOR = "#7d8b62";
const SAND_COLOR = "#d8c18f";
const ENDPOINT_CONNECTION_EPSILON = 0.001;
const TERRAIN_COLORS: Record<string, string> = {
  plains: "#9aa86a",
  farmland: "#b4b06c",
  forest: "#5f7d49",
  hills: "#8d875d",
  mountains: "#7b7468",
  desert: "#c5ad72",
  marsh: "#61775f",
  steppe: "#a39d69",
};

export function MapViewport(props: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  const cameraRef = useRef(props.camera);
  propsRef.current = props;
  cameraRef.current = props.camera;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frameHandle = 0;
    let dragVertex: { provinceId: string; vertexIndex: number } | null = null;
    let dragSourceVertex: { role: SourceRole; layerId: string; featureId: string; vertexIndex: number } | null = null;
    let dragPoint: SelectionState | null = null;
    let drawing = false;
    let lastDrawPoint: MapCoordinate | null = null;
    let panning = false;
    let spacePressed = false;
    let lastPointer = { x: 0, y: 0 };

    const getLayer = (id: string) => propsRef.current.layerStates.find((layer) => layer.id === id);
    const isVisible = (id: string) => getLayer(id)?.visible !== false;
    const isSelectable = (id: string) => getLayer(id)?.selectable !== false;
    const isLocked = (id: string) => getLayer(id)?.locked === true;
    const layerOpacity = (id: string, fallback = 1) => getLayer(id)?.opacity ?? fallback;
    const pointEntities = (): RenderPoint[] => [
      ...propsRef.current.settlements.map((item) => ({ id: item.id, kind: "settlement" as const, position: item.position })),
      ...propsRef.current.resources.map((item) => ({ id: item.id, kind: "resource" as const, position: item.position })),
      ...propsRef.current.strategicPoints.map((item) => ({ id: item.id, kind: "strategic_point" as const, position: item.position })),
    ];
    const sourceGroups = () => [
      { id: REFERENCE_LAYER_IDS.coastlines, layers: propsRef.current.sourceCoastlines, color: "#ead8b0", width: 2 },
      { id: REFERENCE_LAYER_IDS.rivers, layers: propsRef.current.sourceRivers, color: "#4f89d7", width: 3 },
      { id: REFERENCE_LAYER_IDS.borders, layers: propsRef.current.sourceBorders, color: "#d39d63", width: 2 },
    ];
    const nationColor = (province: Province) => {
      const nation = province.ownerNationId
        ? propsRef.current.nations.find((item) => item.id === province.ownerNationId)
        : null;
      return parseHexColor(nation?.color ?? "", "#4c3825");
    };
    const provinceFillColor = (province: Province, selected: boolean) => {
      if (selected) return "#735431";
      if (propsRef.current.viewMode === "terrain") {
        return TERRAIN_COLORS[province.terrainProfile ?? ""] ?? "#7d8b62";
      }
      return nationColor(province);
    };
    const toScreen = (point: MapCoordinate) =>
      mapToScreenCoordinate(point.x, point.y, cameraRef.current);
    const mapPoint = (event: MouseEvent | PointerEvent | WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      return screenToMapCoordinate(event.clientX - rect.left, event.clientY - rect.top, cameraRef.current);
    };
    const screenPoint = (event: MouseEvent | PointerEvent | WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const applyCamera = (next: CameraState) => {
      cameraRef.current = next;
      propsRef.current.onCameraChange(next);
    };
    const resize = () => {
      const rect = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const drawPath = (
      points: MapCoordinate[],
      style: { stroke: string; width: number; alpha?: number; fill?: string; close?: boolean },
    ) => {
      if (points.length === 0) return;
      context.beginPath();
      const start = toScreen(points[0]);
      context.moveTo(start.x, start.y);
      for (const point of points.slice(1)) {
        const next = toScreen(point);
        context.lineTo(next.x, next.y);
      }
      if (style.close) context.closePath();
      if (style.fill) {
        context.globalAlpha = style.alpha ?? 1;
        context.fillStyle = style.fill;
        context.fill();
      }
      context.globalAlpha = style.alpha ?? 1;
      context.strokeStyle = style.stroke;
      context.lineWidth = style.width;
      context.lineJoin = "round";
      context.lineCap = "round";
      context.stroke();
      context.globalAlpha = 1;
    };
    const drawCircle = (point: MapCoordinate, radius: number, fill: string, stroke: string, lineWidth: number) => {
      const screen = toScreen(point);
      context.beginPath();
      context.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
      context.strokeStyle = stroke;
      context.lineWidth = lineWidth;
      context.stroke();
    };
    const drawDashedEndpoint = (point: MapCoordinate) => {
      const screen = toScreen(point);
      context.save();
      context.beginPath();
      context.setLineDash([3, 3]);
      context.arc(screen.x, screen.y, 8, 0, Math.PI * 2);
      context.strokeStyle = "#fff4cf";
      context.lineWidth = 2;
      context.stroke();
      context.restore();
    };
    const drawLabel = (point: MapCoordinate, text: string, accent = "#fff4e3") => {
      const screen = toScreen(point);
      context.font = "12px 'Segoe UI', 'Noto Sans KR', sans-serif";
      const metrics = context.measureText(text);
      const width = metrics.width + 14;
      const height = 22;
      const x = screen.x - width / 2;
      const y = screen.y - 34;
      context.fillStyle = "rgba(20, 15, 12, 0.8)";
      context.fillRect(x, y, width, height);
      context.strokeStyle = "rgba(255, 228, 191, 0.22)";
      context.lineWidth = 1;
      context.strokeRect(x, y, width, height);
      context.fillStyle = accent;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(text, screen.x, y + height / 2);
    };
    const hasConnectedCoastlineEndpoint = (
      layerId: string,
      featureId: string,
      endpoint: MapCoordinate,
    ) => {
      for (const layer of propsRef.current.sourceCoastlines) {
        if (!layer.id.startsWith("manual-")) continue;
        for (const feature of layer.features) {
          const segment = feature.geometry[0];
          if (!segment || segment.length < 2) continue;
          const endpoints = [segment[0], segment[segment.length - 1]];
          for (const candidate of endpoints) {
            const sameFeature = layer.id === layerId && feature.id === featureId;
            const samePoint =
              Math.abs(candidate.x - endpoint.x) <= ENDPOINT_CONNECTION_EPSILON &&
              Math.abs(candidate.y - endpoint.y) <= ENDPOINT_CONNECTION_EPSILON;
            if (sameFeature && samePoint) continue;
            if (samePoint) return true;
          }
        }
      }
      return false;
    };
    const render = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      context.clearRect(0, 0, width, height);

      context.fillStyle = SEA_COLOR;
      const topLeft = toScreen({ x: 0, y: 0 });
      const bottomRight = toScreen({ x: propsRef.current.mapWidth, y: propsRef.current.mapHeight });
      context.fillRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
      context.strokeStyle = "#46331f";
      context.lineWidth = 5;
      context.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);

      context.strokeStyle = "rgba(129, 104, 75, 0.18)";
      context.lineWidth = 1;
      for (let x = 0; x <= propsRef.current.mapWidth; x += 256) {
        const start = toScreen({ x, y: 0 });
        const end = toScreen({ x, y: propsRef.current.mapHeight });
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
        context.stroke();
      }
      for (let y = 0; y <= propsRef.current.mapHeight; y += 256) {
        const start = toScreen({ x: 0, y });
        const end = toScreen({ x: propsRef.current.mapWidth, y });
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
        context.stroke();
      }

      for (const group of sourceGroups()) {
        if (!isVisible(group.id)) continue;
        for (const layer of group.layers) {
          for (const feature of layer.features) {
            for (const segment of feature.geometry) {
              if (group.id === REFERENCE_LAYER_IDS.coastlines && segment.length >= 3) {
                drawPath(segment, {
                  stroke: SAND_COLOR,
                  width: 3,
                  alpha: 1,
                  close: true,
                  fill: LAND_COLOR,
                });
              } else {
              drawPath(segment, {
                stroke: group.color,
                width: group.width,
                alpha: 0.95,
                close: layer.geometryType === "polygon",
              });
              }
              if (group.id === REFERENCE_LAYER_IDS.coastlines && layer.id.startsWith("manual-") && segment.length >= 2) {
                const start = segment[0];
                const end = segment[segment.length - 1];
                if (!hasConnectedCoastlineEndpoint(layer.id, feature.id, start)) {
                  drawDashedEndpoint(start);
                }
                if (!hasConnectedCoastlineEndpoint(layer.id, feature.id, end)) {
                  drawDashedEndpoint(end);
                }
              }
              const selected =
                propsRef.current.selection.kind === "source_feature" &&
                propsRef.current.selection.layerId === layer.id &&
                propsRef.current.selection.featureId === feature.id;
              if (selected && layer.id.startsWith("manual-")) {
                for (const vertex of segment) {
                  drawCircle(vertex, 5, "#fff2d4", "#201710", 1);
                }
              }
            }
          }
        }
      }

      if (isVisible(GAME_LAYER_IDS.provinces)) {
        for (const province of propsRef.current.provinces) {
          const selected =
            propsRef.current.selection.kind === "province" &&
            propsRef.current.selection.provinceId === province.id;
          if (province.polygon.length >= 3) {
            context.globalAlpha = selected ? 0.34 : 0.22 * layerOpacity(GAME_LAYER_IDS.provinces, 0.92);
            context.fillStyle = provinceFillColor(province, selected);
            context.beginPath();
            const start = toScreen(province.polygon[0]);
            context.moveTo(start.x, start.y);
            for (const point of province.polygon.slice(1)) {
              const next = toScreen(point);
              context.lineTo(next.x, next.y);
            }
            context.closePath();
            context.fill();
            context.globalAlpha = 1;
            drawPath(province.polygon, {
              stroke: selected ? "#fff2d4" : propsRef.current.viewMode === "terrain" ? "#f6e2b4" : "#f0d7a6",
              width: selected ? 3 : 2,
              alpha: 0.95,
              close: true,
            });
          }
          if (selected) {
            for (const vertex of province.polygon) {
              drawCircle(vertex, 7, "#fff2d4", "#201710", 2);
            }
            drawLabel(centroidOfPolygon(province.polygon), province.name, "#ffe3b2");
          }
        }
      }

      for (const item of pointEntities()) {
        const layerId =
          item.kind === "settlement"
            ? GAME_LAYER_IDS.settlements
            : item.kind === "resource"
              ? GAME_LAYER_IDS.resources
              : GAME_LAYER_IDS.strategicPoints;
        if (!isVisible(layerId)) continue;
        const selected =
          (item.kind === "settlement" &&
            propsRef.current.selection.kind === "settlement" &&
            propsRef.current.selection.settlementId === item.id) ||
          (item.kind === "resource" &&
            propsRef.current.selection.kind === "resource" &&
            propsRef.current.selection.resourceId === item.id) ||
          (item.kind === "strategic_point" &&
            propsRef.current.selection.kind === "strategic_point" &&
            propsRef.current.selection.strategicPointId === item.id);
        const fill =
          item.kind === "resource"
            ? "#5d8d43"
            : item.kind === "strategic_point"
              ? "#bf5f3d"
              : "#355fa8";
        const radius = item.kind === "strategic_point" ? 16 : item.kind === "resource" ? 12 : 14;
        drawCircle(item.position, radius, fill, selected ? "#fff2d4" : "#201710", selected ? 4 : 2);
        if (selected) {
          const name =
            item.kind === "settlement"
              ? propsRef.current.settlements.find((entry) => entry.id === item.id)?.name
              : item.kind === "resource"
                ? propsRef.current.resources.find((entry) => entry.id === item.id)?.name
                : propsRef.current.strategicPoints.find((entry) => entry.id === item.id)?.name;
          if (name) drawLabel(item.position, name);
        }
      }

      if (propsRef.current.draftProvincePoints.length > 0) {
        drawPath(propsRef.current.draftProvincePoints, {
          stroke: "#e7d7aa",
          width: 2,
          alpha: 0.9,
        });
        for (const vertex of propsRef.current.draftProvincePoints) {
          drawCircle(vertex, 6, "#f8edd7", "#201710", 1);
        }
      }

      frameHandle = window.requestAnimationFrame(render);
    };

    const findProvinceVertex = (point: MapCoordinate) => {
      const selection = propsRef.current.selection;
      if (selection.kind !== "province") return null;
      const province = propsRef.current.provinces.find((item) => item.id === selection.provinceId);
      if (!province || isLocked(GAME_LAYER_IDS.provinces)) return null;
      for (let i = 0; i < province.polygon.length; i += 1) {
        if (Math.hypot(province.polygon[i].x - point.x, province.polygon[i].y - point.y) <= 20 / cameraRef.current.zoom) {
          return { provinceId: province.id, vertexIndex: i };
        }
      }
      return null;
    };
    const findSourceVertex = (point: MapCoordinate) => {
      const selection = propsRef.current.selection;
      if (selection.kind !== "source_feature") return null;
      const groups = {
        coastline: propsRef.current.sourceCoastlines,
        river: propsRef.current.sourceRivers,
        border: propsRef.current.sourceBorders,
      };
      const layer = groups[selection.layerRole].find((item) => item.id === selection.layerId);
      if (!layer || !layer.id.startsWith("manual-")) return null;
      const layerKey =
        selection.layerRole === "coastline"
          ? REFERENCE_LAYER_IDS.coastlines
          : selection.layerRole === "river"
            ? REFERENCE_LAYER_IDS.rivers
            : REFERENCE_LAYER_IDS.borders;
      if (isLocked(layerKey)) return null;
      const feature = layer.features.find((item) => item.id === selection.featureId);
      if (!feature) return null;
      for (const segment of feature.geometry) {
        for (let index = 0; index < segment.length; index += 1) {
          if (Math.hypot(segment[index].x - point.x, segment[index].y - point.y) <= 18 / cameraRef.current.zoom) {
            return {
              role: selection.layerRole,
              layerId: selection.layerId,
              featureId: selection.featureId,
              vertexIndex: index,
            };
          }
        }
      }
      return null;
    };
    const findSourceInsertion = (point: MapCoordinate) => {
      const selection = propsRef.current.selection;
      if (selection.kind !== "source_feature") return null;
      const groups = {
        coastline: propsRef.current.sourceCoastlines,
        river: propsRef.current.sourceRivers,
        border: propsRef.current.sourceBorders,
      };
      const layer = groups[selection.layerRole].find((item) => item.id === selection.layerId);
      if (!layer || !layer.id.startsWith("manual-")) return null;
      const feature = layer.features.find((item) => item.id === selection.featureId);
      if (!feature) return null;
      let best:
        | { role: SourceRole; layerId: string; featureId: string; segmentIndex: number; vertexIndex: number; distance: number }
        | null = null;
      for (let segmentIndex = 0; segmentIndex < feature.geometry.length; segmentIndex += 1) {
        const segment = feature.geometry[segmentIndex];
        for (let vertexIndex = 0; vertexIndex < segment.length - 1; vertexIndex += 1) {
          const distance = distanceToSegment(point, segment[vertexIndex], segment[vertexIndex + 1]);
          if (distance <= 14 / cameraRef.current.zoom && (!best || distance < best.distance)) {
            best = {
              role: selection.layerRole,
              layerId: selection.layerId,
              featureId: selection.featureId,
              segmentIndex,
              vertexIndex,
              distance,
            };
          }
        }
      }
      return best;
    };
    const findSourceEndpoint = (point: MapCoordinate) => {
      if (propsRef.current.drawTarget === "province") return null;
      const groups = {
        coastline: propsRef.current.sourceCoastlines,
        river: propsRef.current.sourceRivers,
        border: propsRef.current.sourceBorders,
      };
      const layers = groups[propsRef.current.drawTarget];
      let best:
        | { role: SourceRole; layerId: string; featureId: string; attachTo: "start" | "end"; point: MapCoordinate; distance: number }
        | null = null;
      for (const layer of layers) {
        if (!layer.id.startsWith("manual-")) continue;
        for (const feature of layer.features) {
          const segment = feature.geometry[0];
          if (!segment || segment.length === 0) continue;
          const endpoints = [
            { attachTo: "start" as const, point: segment[0] },
            { attachTo: "end" as const, point: segment[segment.length - 1] },
          ];
          for (const endpoint of endpoints) {
            const distance = Math.hypot(endpoint.point.x - point.x, endpoint.point.y - point.y);
            if (distance <= 20 / cameraRef.current.zoom && (!best || distance < best.distance)) {
              best = {
                role: propsRef.current.drawTarget,
                layerId: layer.id,
                featureId: feature.id,
                attachTo: endpoint.attachTo,
                point: endpoint.point,
                distance,
              };
            }
          }
        }
      }
      return best;
    };
    const findPointEntity = (point: MapCoordinate): SelectionState => {
      for (const item of pointEntities()) {
        const layerId =
          item.kind === "settlement"
            ? GAME_LAYER_IDS.settlements
            : item.kind === "resource"
              ? GAME_LAYER_IDS.resources
              : GAME_LAYER_IDS.strategicPoints;
        if (!isSelectable(layerId)) continue;
        if (Math.hypot(item.position.x - point.x, item.position.y - point.y) <= 24 / cameraRef.current.zoom) {
          if (item.kind === "settlement") return { kind: "settlement", settlementId: item.id };
          if (item.kind === "resource") return { kind: "resource", resourceId: item.id };
          return { kind: "strategic_point", strategicPointId: item.id };
        }
      }
      return { kind: "none" };
    };
    const findProvince = (point: MapCoordinate): SelectionState => {
      if (!isSelectable(GAME_LAYER_IDS.provinces)) return { kind: "none" };
      for (let i = propsRef.current.provinces.length - 1; i >= 0; i -= 1) {
        const province = propsRef.current.provinces[i];
        if (province.polygon.length >= 3 && pointInPolygon(point, province.polygon)) {
          return { kind: "province", provinceId: province.id };
        }
      }
      return { kind: "none" };
    };
    const hitSourceFeature = (point: MapCoordinate, layer: SourceLayer): SourceFeature | null => {
      for (const feature of layer.features) {
        if (layer.geometryType === "polygon") {
          if (feature.geometry.some((ring) => ring.length >= 3 && pointInPolygon(point, ring))) return feature;
          continue;
        }
        for (const path of feature.geometry) {
          for (let i = 0; i < path.length - 1; i += 1) {
            if (distanceToSegment(point, path[i], path[i + 1]) <= 16 / cameraRef.current.zoom) return feature;
          }
        }
      }
      return null;
    };
    const findSource = (point: MapCoordinate): SelectionState => {
      for (const group of sourceGroups()) {
        if (!isSelectable(group.id)) continue;
        for (const layer of group.layers) {
          const feature = hitSourceFeature(point, layer);
          if (feature) return { kind: "source_feature", layerRole: layer.role, layerId: layer.id, featureId: feature.id };
        }
      }
      return { kind: "none" };
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const pointer = screenPoint(event);
      const before = screenToMapCoordinate(pointer.x, pointer.y, cameraRef.current);
      const nextZoom = clampZoom(cameraRef.current.zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12));
      const nextPointer = mapToScreenCoordinate(before.x, before.y, { ...cameraRef.current, zoom: nextZoom });
      applyCamera({
        x: cameraRef.current.x + (pointer.x - nextPointer.x),
        y: cameraRef.current.y + (pointer.y - nextPointer.y),
        zoom: nextZoom,
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      const wantsPan = event.button === 1 || (event.button === 0 && spacePressed);
      const point = mapPoint(event);
      propsRef.current.onPointerMapMove(point);
      if (wantsPan) {
        panning = true;
        lastPointer = { x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      if (propsRef.current.activeTool === "draw") {
        drawing = true;
        const continuation = findSourceEndpoint(point);
        const startPoint = continuation?.point ?? point;
        lastDrawPoint = startPoint;
        propsRef.current.onStartDrawStroke(
          startPoint,
          continuation
            ? {
                role: continuation.role,
                layerId: continuation.layerId,
                featureId: continuation.featureId,
                attachTo: continuation.attachTo,
              }
            : null,
        );
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      if (propsRef.current.activeTool === "point") {
        propsRef.current.onCreatePlacement(point);
        return;
      }
      const vertex = findProvinceVertex(point);
      if (vertex) {
        dragVertex = vertex;
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      const sourceVertex = findSourceVertex(point);
      if (sourceVertex) {
        dragSourceVertex = sourceVertex;
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      const pointSelection = findPointEntity(point);
      if (
        pointSelection.kind !== "none" &&
        !isLocked(
          pointSelection.kind === "settlement"
            ? GAME_LAYER_IDS.settlements
            : pointSelection.kind === "resource"
              ? GAME_LAYER_IDS.resources
              : GAME_LAYER_IDS.strategicPoints,
        )
      ) {
        dragPoint = pointSelection;
        propsRef.current.onSelectionChange(pointSelection);
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      const provinceSelection = findProvince(point);
      if (provinceSelection.kind !== "none") {
        propsRef.current.onSelectionChange(provinceSelection);
        return;
      }
      propsRef.current.onSelectionChange(findSource(point));
    };
    const onPointerMove = (event: PointerEvent) => {
      const point = mapPoint(event);
      propsRef.current.onPointerMapMove(point);
      if (drawing) {
        if (
          !lastDrawPoint ||
          Math.hypot(point.x - lastDrawPoint.x, point.y - lastDrawPoint.y) >=
            sampleDistanceForDraw(cameraRef.current.zoom, propsRef.current.drawTarget)
        ) {
          lastDrawPoint = point;
          propsRef.current.onAppendDraftProvinceVertex(point);
        }
        return;
      }
      if (dragVertex) {
        propsRef.current.onMoveProvinceVertex(dragVertex.provinceId, dragVertex.vertexIndex, point);
        return;
      }
      if (dragSourceVertex) {
        propsRef.current.onMoveSourceFeatureVertex(
          dragSourceVertex.role,
          dragSourceVertex.layerId,
          dragSourceVertex.featureId,
          dragSourceVertex.vertexIndex,
          point,
        );
        return;
      }
      if (dragPoint) {
        propsRef.current.onMovePointEntity(dragPoint, point);
        return;
      }
      if (!panning) return;
      const dx = event.clientX - lastPointer.x;
      const dy = event.clientY - lastPointer.y;
      lastPointer = { x: event.clientX, y: event.clientY };
      applyCamera({
        x: cameraRef.current.x + dx,
        y: cameraRef.current.y + dy,
        zoom: cameraRef.current.zoom,
      });
    };
    const stopPointer = (event?: PointerEvent) => {
      if (drawing) {
        const pointCount = propsRef.current.draftProvincePoints.length;
        const enough =
          (propsRef.current.drawTarget === "province" && pointCount >= 3) ||
          (propsRef.current.drawTarget !== "province" && pointCount >= 2);
        if (enough) {
          propsRef.current.onFinalizeProvince();
        }
      }
      if (event && canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      drawing = false;
      lastDrawPoint = null;
      dragVertex = null;
      dragSourceVertex = null;
      dragPoint = null;
      panning = false;
    };
    const onDoubleClick = () => {
      if (
        propsRef.current.activeTool === "draw" &&
        ((propsRef.current.drawTarget === "province" && propsRef.current.draftProvincePoints.length >= 3) ||
          (propsRef.current.drawTarget !== "province" && propsRef.current.draftProvincePoints.length >= 2))
      ) {
        propsRef.current.onFinalizeProvince();
      }
    };
    const onDoubleClickPointer = (event: MouseEvent) => {
      if (propsRef.current.activeTool === "select") {
        const point = mapPoint(event);
        const insertion = findSourceInsertion(point);
        if (insertion) {
          propsRef.current.onInsertSourceFeatureVertex(
            insertion.role,
            insertion.layerId,
            insertion.featureId,
            insertion.segmentIndex,
            insertion.vertexIndex,
            point,
          );
          return;
        }
      }
      onDoubleClick();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space") spacePressed = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") spacePressed = false;
    };

    resize();
    render();
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", stopPointer);
    canvas.addEventListener("pointerleave", stopPointer);
    canvas.addEventListener("pointercancel", stopPointer);
    canvas.addEventListener("dblclick", onDoubleClickPointer);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    return () => {
      window.cancelAnimationFrame(frameHandle);
      observer.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", stopPointer);
      canvas.removeEventListener("pointerleave", stopPointer);
      canvas.removeEventListener("pointercancel", stopPointer);
      canvas.removeEventListener("dblclick", onDoubleClickPointer);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  return (
    <div className="viewport-shell">
      <div className="viewport-hint">
        <span>휠: 확대/축소</span>
        <span>가운데 버튼 드래그 / Space + 드래그: 화면 이동</span>
        <span>브러시: 클릭으로 정점 추가, 더블클릭 또는 Enter로 확정</span>
      </div>
      <div ref={hostRef} className="viewport-host">
        <canvas ref={canvasRef} className="map-canvas" />
      </div>
    </div>
  );
}
