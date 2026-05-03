import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createId } from "./editor/data/id";
import {
  deserializeProject,
  PROJECT_VERSION,
  serializeGameExport,
  serializeProject,
  type MapProject,
} from "./editor/data/project";
import {
  createDefaultLayerStates,
  type LayerState,
  type MapViewMode,
  type Nation,
  type PlacementKind,
  type Province,
  type Region,
  type ResourcePoint,
  type SelectionState,
  type Settlement,
  type SourceLayer,
  type SourceRole,
  type StrategicPoint,
  type TerrainKind,
} from "./editor/data/mapTypes";
import { MapViewport } from "./editor/viewport/MapViewport";
import {
  DEFAULT_CAMERA,
  MAP_BACKGROUND_COLOR,
  MAP_HEIGHT,
  MAP_WIDTH,
  type CameraState,
  type MapCoordinate,
} from "./editor/viewport/camera";
import "./App.css";

type SaveTextFileResult = { path: string };
type InspectorTab = "selection" | "world" | "source";
type ToolbarTab = "edit" | "layers";
type ProjectSnapshot = Omit<MapProject, "savedAt" | "version">;
type EditorHistoryEntry = {
  snapshot: ProjectSnapshot;
  draftShape: MapCoordinate[];
  selection: SelectionState;
};
type DrawContinuation = {
  role: SourceRole;
  layerId: string;
  featureId: string;
  attachTo: "start" | "end";
};
const tools = [
  { tool: "select", key: "V", name: "선택" },
  { tool: "draw", key: "G", name: "브러시" },
  { tool: "point", key: "P", name: "거점" },
] as const;
const drawTargets = [
  { kind: "coastline", label: "해안선" },
  { kind: "river", label: "강" },
  { kind: "border", label: "국경" },
  { kind: "province", label: "프로빈스" },
] as const;
type DrawTarget = (typeof drawTargets)[number]["kind"];
const placements: Array<{ kind: PlacementKind; label: string }> = [
  { kind: "city", label: "도시" },
  { kind: "capital", label: "수도" },
  { kind: "port", label: "항구" },
  { kind: "resource", label: "자원" },
  { kind: "strategic_point", label: "전략 거점" },
];
const imports: Array<{ role: SourceRole; label: string }> = [
  { role: "coastline", label: "해안선 가져오기" },
  { role: "river", label: "강 가져오기" },
  { role: "border", label: "국경 가져오기" },
];
const viewModes: Array<{ value: MapViewMode; label: string }> = [
  { value: "nation", label: "국가 보기" },
  { value: "terrain", label: "지형 보기" },
];
const terrainOptions: Array<{ value: TerrainKind; label: string }> = [
  { value: "plains", label: "평야" },
  { value: "farmland", label: "농지" },
  { value: "forest", label: "산림" },
  { value: "hills", label: "구릉" },
  { value: "mountains", label: "산악" },
  { value: "desert", label: "사막" },
  { value: "marsh", label: "습지" },
  { value: "steppe", label: "초원" },
];

const fmt = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "--");
const ts = (v: string | null) => (v ? new Date(v).toLocaleString() : "없음");
const editable = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
const projectNameDefault = () => "새 역사 전략 지도";
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const selectionLabel = (selection: SelectionState) => {
  switch (selection.kind) {
    case "none":
      return "없음";
    case "province":
      return "프로빈스";
    case "settlement":
      return "정착지";
    case "resource":
      return "자원";
    case "strategic_point":
      return "전략 거점";
    case "source_feature":
      return "소스 피처";
  }
};
const sig = (data: unknown) => JSON.stringify(data);
const mergeLayerStates = (next?: LayerState[]) => {
  const defaults = createDefaultLayerStates();
  if (!next?.length) return defaults;
  const map = new Map(next.map((x) => [x.id, x]));
  return defaults.map((x) => map.get(x.id) ?? x);
};
const signatureFromProject = (project: ProjectSnapshot) => sig(project);
const createProvince = (polygon: MapCoordinate[]): Province => ({
  id: createId("province"),
  name: `Province ${Date.now().toString().slice(-4)}`,
  polygon,
});
const createRegion = (): Region => ({
  id: createId("region"),
  name: `Region ${Date.now().toString().slice(-4)}`,
  provinceIds: [],
});
const createNation = (): Nation => ({
  id: createId("nation"),
  name: `Nation ${Date.now().toString().slice(-4)}`,
  color: "#8f6641",
  ownedProvinceIds: [],
});
const createSettlement = (type: Settlement["type"], position: MapCoordinate): Settlement => ({
  id: createId("settlement"),
  type,
  name: type === "capital" ? "Capital" : type === "port" ? "Port" : "City",
  position,
});
const createResource = (position: MapCoordinate): ResourcePoint => ({
  id: createId("resource"),
  type: "generic_resource",
  name: "Resource",
  position,
  amountTier: 1,
});
const createStrategic = (position: MapCoordinate): StrategicPoint => ({
  id: createId("strategic"),
  type: "generic_strategic_point",
  name: "Strategic Point",
  position,
  importance: 1,
});
const withoutId = (ids: string[], id: string) => ids.filter((item) => item !== id);
const upsertId = (ids: string[], id: string) => (ids.includes(id) ? ids : [...ids, id]);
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
const perpendicularDistance = (point: MapCoordinate, start: MapCoordinate, end: MapCoordinate) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / Math.hypot(dx, dy);
};
const simplifySegment = (points: MapCoordinate[], tolerance: number): MapCoordinate[] => {
  if (points.length <= 2) return points;
  let maxDistance = 0;
  let splitIndex = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(points[index], points[0], points[points.length - 1]);
    if (distance > maxDistance) {
      maxDistance = distance;
      splitIndex = index;
    }
  }
  if (maxDistance <= tolerance) return [points[0], points[points.length - 1]];
  const left = simplifySegment(points.slice(0, splitIndex + 1), tolerance);
  const right = simplifySegment(points.slice(splitIndex), tolerance);
  return [...left.slice(0, -1), ...right];
};

function App() {
  const [mouse, setMouse] = useState<MapCoordinate>({ x: 0, y: 0 });
  const [camera, setCamera] = useState<CameraState>(DEFAULT_CAMERA);
  const [activeTool, setActiveTool] = useState<"select" | "draw" | "point">("select");
  const [drawTarget, setDrawTarget] = useState<DrawTarget>("province");
  const [viewMode, setViewMode] = useState<MapViewMode>("nation");
  const [placement, setPlacement] = useState<PlacementKind>("city");
  const [draftShape, setDraftShape] = useState<MapCoordinate[]>([]);
  const [drawContinuation, setDrawContinuation] = useState<DrawContinuation | null>(null);
  const [selection, setSelection] = useState<SelectionState>({ kind: "none" });
  const [projectId, setProjectId] = useState(() => createId("project"));
  const [projectName, setProjectName] = useState(projectNameDefault);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [status, setStatus] = useState("Ready");
  const [layerStates, setLayerStates] = useState<LayerState[]>(createDefaultLayerStates);
  const [sourceCoastlines, setSourceCoastlines] = useState<SourceLayer[]>([]);
  const [sourceRivers, setSourceRivers] = useState<SourceLayer[]>([]);
  const [sourceBorders, setSourceBorders] = useState<SourceLayer[]>([]);
  const [provinces, setProvinces] = useState<Province[]>([]);
  const [regions, setRegions] = useState<MapProject["regions"]>([]);
  const [nations, setNations] = useState<MapProject["nations"]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [resources, setResources] = useState<ResourcePoint[]>([]);
  const [strategicPoints, setStrategicPoints] = useState<StrategicPoint[]>([]);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("selection");
  const [toolbarTab, setToolbarTab] = useState<ToolbarTab>("edit");
  const historyRef = useRef<EditorHistoryEntry[]>([]);
  const getLayerState = (layerId: string) => layerStates.find((layer) => layer.id === layerId);
  const isLayerLocked = (layerId: string) => getLayerState(layerId)?.locked === true;

  const snapshot = useMemo(
    () => ({
      projectId,
      name: projectName,
      map: { width: MAP_WIDTH, height: MAP_HEIGHT, backgroundColor: MAP_BACKGROUND_COLOR },
      layerStates,
      sourceCoastlines,
      sourceRivers,
      sourceBorders,
      provinces,
      regions,
      nations,
      settlements,
      resources,
      strategicPoints,
    }),
    [layerStates, nations, projectId, projectName, provinces, regions, resources, settlements, sourceBorders, sourceCoastlines, sourceRivers, strategicPoints],
  );
  const isDirty = projectPath === null || savedSignature !== signatureFromProject(snapshot);
  const pushHistory = () => {
    historyRef.current = [
      ...historyRef.current.slice(-99),
      {
        snapshot: clone(snapshot),
        draftShape: clone(draftShape),
        selection: clone(selection),
      },
    ];
  };
  const applySnapshot = (next: ProjectSnapshot, nextSelection: SelectionState, nextDraftShape: MapCoordinate[]) => {
    setProjectId(next.projectId);
    setProjectName(next.name);
    setLayerStates(next.layerStates);
    setSourceCoastlines(next.sourceCoastlines);
    setSourceRivers(next.sourceRivers);
    setSourceBorders(next.sourceBorders);
    setProvinces(next.provinces);
    setRegions(next.regions);
    setNations(next.nations);
    setSettlements(next.settlements);
    setResources(next.resources);
    setStrategicPoints(next.strategicPoints);
    setSelection(nextSelection);
    setDraftShape(nextDraftShape);
    setDrawContinuation(null);
  };
  const undo = () => {
    if (draftShape.length > 0) {
      setDraftShape([]);
      setStatus("현재 브러시를 취소했습니다");
      return;
    }
    const previous = historyRef.current[historyRef.current.length - 1];
    if (!previous) {
      setStatus("되돌릴 작업이 없습니다");
      return;
    }
    historyRef.current = historyRef.current.slice(0, -1);
    applySnapshot(previous.snapshot, previous.selection, previous.draftShape);
    setStatus("이전 작업으로 되돌렸습니다");
  };
  const selectedProvince = selection.kind === "province" ? provinces.find((x) => x.id === selection.provinceId) ?? null : null;
  const selectedSettlement = selection.kind === "settlement" ? settlements.find((x) => x.id === selection.settlementId) ?? null : null;
  const selectedResource = selection.kind === "resource" ? resources.find((x) => x.id === selection.resourceId) ?? null : null;
  const selectedStrategic = selection.kind === "strategic_point" ? strategicPoints.find((x) => x.id === selection.strategicPointId) ?? null : null;
  const selectedProvinceCapital =
    selectedProvince?.capitalSettlementId
      ? settlements.find((item) => item.id === selectedProvince.capitalSettlementId) ?? null
      : null;
  const provinceAtCoordinate = (position: MapCoordinate) =>
    [...provinces].reverse().find((province) => province.polygon.length >= 3 && pointInPolygon(position, province.polygon));
  const selectedSettlementProvince =
    selectedSettlement?.provinceId
      ? provinces.find((item) => item.id === selectedSettlement.provinceId) ?? null
      : null;
  const selectedSettlementNation =
    selectedSettlement?.ownerNationId
      ? nations.find((item) => item.id === selectedSettlement.ownerNationId) ?? null
      : null;
  const selectedSource = useMemo(() => {
    if (selection.kind !== "source_feature") return null;
    const groups = { coastline: sourceCoastlines, river: sourceRivers, border: sourceBorders };
    const layer = groups[selection.layerRole].find((x) => x.id === selection.layerId);
    const feature = layer?.features.find((x) => x.id === selection.featureId);
    return layer && feature ? { layer, feature } : null;
  }, [selection, sourceBorders, sourceCoastlines, sourceRivers]);

  useEffect(() => {
    if (selection.kind === "source_feature") {
      setInspectorTab("source");
      return;
    }
    if (selection.kind === "none") {
      setInspectorTab("world");
      return;
    }
    setInspectorTab("selection");
  }, [selection.kind]);

  const deleteSelected = () => {
    if (selection.kind !== "none") pushHistory();
    if (selection.kind === "province") {
      setProvinces((c) => c.filter((x) => x.id !== selection.provinceId));
      setRegions((current) =>
        current.map((region) => ({
          ...region,
          provinceIds: withoutId(region.provinceIds, selection.provinceId),
        })),
      );
      setNations((current) =>
        current.map((nation) => ({
          ...nation,
          ownedProvinceIds: withoutId(nation.ownedProvinceIds, selection.provinceId),
        })),
      );
      setSettlements((current) =>
        current.map((settlement) =>
          settlement.provinceId === selection.provinceId
            ? { ...settlement, provinceId: undefined }
            : settlement,
        ),
      );
      setResources((current) =>
        current.map((resource) =>
          resource.provinceId === selection.provinceId
            ? { ...resource, provinceId: undefined }
            : resource,
        ),
      );
      setStrategicPoints((current) =>
        current.map((point) =>
          point.provinceId === selection.provinceId
            ? { ...point, provinceId: undefined }
            : point,
        ),
      );
    }
    if (selection.kind === "settlement") {
      setSettlements((c) => c.filter((x) => x.id !== selection.settlementId));
      setProvinces((current) =>
        current.map((province) =>
          province.capitalSettlementId === selection.settlementId
            ? { ...province, capitalSettlementId: undefined }
            : province,
        ),
      );
      setNations((current) =>
        current.map((nation) =>
          nation.capitalSettlementId === selection.settlementId
            ? { ...nation, capitalSettlementId: undefined }
            : nation,
        ),
      );
    }
    if (selection.kind === "resource") setResources((c) => c.filter((x) => x.id !== selection.resourceId));
    if (selection.kind === "strategic_point") setStrategicPoints((c) => c.filter((x) => x.id !== selection.strategicPointId));
    if (selection.kind === "source_feature") {
      const removeFromLayers = (current: SourceLayer[]) =>
        current
          .map((layer) =>
            layer.id === selection.layerId
              ? {
                  ...layer,
                  features: layer.features.filter((feature) => feature.id !== selection.featureId),
                }
              : layer,
          )
          .filter((layer) => layer.features.length > 0);
      if (selection.layerRole === "coastline") setSourceCoastlines(removeFromLayers);
      if (selection.layerRole === "river") setSourceRivers(removeFromLayers);
      if (selection.layerRole === "border") setSourceBorders(removeFromLayers);
      setSelection({ kind: "none" });
      setStatus("브러시 선을 삭제했습니다");
    }
    if (selection.kind !== "none" && selection.kind !== "source_feature") {
      setSelection({ kind: "none" });
      setStatus("선택 항목을 삭제했습니다");
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (editable(event.target)) return;
      if (event.code === "KeyV") setActiveTool("select");
      else if (event.code === "KeyG") setActiveTool("draw");
      else if (event.code === "KeyP") setActiveTool("point");
      else if ((event.ctrlKey || event.metaKey) && event.code === "KeyZ") {
        event.preventDefault();
        undo();
      }
      else if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
        event.preventDefault();
        void saveProject();
      } else if ((event.ctrlKey || event.metaKey) && event.code === "KeyO") {
        event.preventDefault();
        void openProject();
      } else if (event.code === "Delete" || event.code === "Backspace") {
        event.preventDefault();
        deleteSelected();
      } else if (event.code === "Escape") {
        setSelection({ kind: "none" });
        setDraftShape([]);
        setDrawContinuation(null);
      } else if (event.code === "Enter" && activeTool === "draw" && draftShape.length >= 2) finalizeDraftShape();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTool, draftShape, selection, drawTarget, snapshot]);

  const buildProject = (): MapProject => ({ version: PROJECT_VERSION, savedAt: new Date().toISOString(), ...snapshot });
  const applyProject = (project: MapProject, path: string) => {
    setProjectId(project.projectId);
    setProjectName(project.name);
    setLayerStates(mergeLayerStates(project.layerStates));
    setSourceCoastlines(project.sourceCoastlines);
    setSourceRivers(project.sourceRivers);
    setSourceBorders(project.sourceBorders);
    setProvinces(project.provinces);
    setRegions(project.regions);
    setNations(project.nations);
    setSettlements(project.settlements);
    setResources(project.resources);
    setStrategicPoints(project.strategicPoints);
    setDraftShape([]);
    setDrawContinuation(null);
    setSelection({ kind: "none" });
    setProjectPath(path);
    setLastSavedAt(project.savedAt);
    setSavedSignature(signatureFromProject({
      projectId: project.projectId,
      name: project.name,
      map: project.map,
      layerStates: mergeLayerStates(project.layerStates),
      sourceCoastlines: project.sourceCoastlines,
      sourceRivers: project.sourceRivers,
      sourceBorders: project.sourceBorders,
      provinces: project.provinces,
      regions: project.regions,
      nations: project.nations,
      settlements: project.settlements,
      resources: project.resources,
      strategicPoints: project.strategicPoints,
    }));
    setStatus(`${project.name} 프로젝트를 열었습니다`);
  };

  const saveProject = async () => {
    try {
      const project = buildProject();
      const result = await invoke<SaveTextFileResult>("save_text_file", {
        payload: serializeProject(project),
        currentPath: projectPath,
        suggestedName: `${project.name.replace(/\s+/g, "_")}.gmapproj`,
        filterName: "Grand Map Project",
        extension: "gmapproj",
      });
      setProjectPath(result.path);
      setLastSavedAt(project.savedAt);
      setSavedSignature(signatureFromProject(snapshot));
      setStatus(`프로젝트를 저장했습니다: ${result.path}`);
    } catch (error) {
      setStatus(error instanceof Error ? `저장 실패: ${error.message}` : "저장 실패");
    }
  };

  const openProject = async () => {
    try {
      const result = await invoke<{ path: string; contents: string } | null>("open_project");
      if (!result) return setStatus("열기를 취소했습니다");
      applyProject(deserializeProject(result.contents), result.path);
    } catch (error) {
      setStatus(error instanceof Error ? `열기 실패: ${error.message}` : "열기 실패");
    }
  };

  const exportGame = async () => {
    try {
      const result = await invoke<SaveTextFileResult>("save_text_file", {
        payload: serializeGameExport(buildProject()),
        suggestedName: `${projectName.replace(/\s+/g, "_")}.gmap.json`,
        filterName: "Grand Map Export",
        extension: "json",
      });
      setStatus(`게임 JSON을 내보냈습니다: ${result.path}`);
    } catch (error) {
      setStatus(error instanceof Error ? `내보내기 실패: ${error.message}` : "내보내기 실패");
    }
  };

  const importLayer = async (role: SourceRole) => {
    try {
      const result = await invoke<SourceLayer | null>("import_vector_layer", { role });
      if (!result) return setStatus("가져오기를 취소했습니다");
      if (role === "coastline") setSourceCoastlines((c) => [...c, result]);
      else if (role === "river") setSourceRivers((c) => [...c, result]);
      else setSourceBorders((c) => [...c, result]);
      setStatus(`${result.name} 레이어를 가져왔습니다`);
    } catch (error) {
      setStatus(error instanceof Error ? `가져오기 실패: ${error.message}` : "가져오기 실패");
    }
  };

  const toggleLayer = (layerId: string, field: "visible" | "locked" | "selectable") =>
    setLayerStates((current) => current.map((layer) => (layer.id === layerId ? { ...layer, [field]: !layer[field] } : layer)));
  const upsertManualSourceLayer = (
    current: SourceLayer[],
    role: SourceRole,
    geometryType: SourceLayer["geometryType"],
    featurePoints: MapCoordinate[],
  ): SourceLayer[] => {
    const manualLayerId = `manual-${role}`;
    const nextFeature = {
      id: createId(role),
      properties: { source: "manual", role },
      geometry: [featurePoints],
    };
    const existing = current.find((layer) => layer.id === manualLayerId);
    if (existing) {
      return current.map((layer) =>
        layer.id === manualLayerId
          ? { ...layer, features: [...layer.features, nextFeature] }
          : layer,
      );
    }
    return [
      ...current,
      {
        id: manualLayerId,
        name: `직접 그린 ${drawTargets.find((item) => item.kind === role)?.label ?? role}`,
        sourceType: "geojson" as const,
        geometryType,
        role,
        features: [nextFeature],
      },
    ];
  };
  const finalizeDraftShape = () => {
    if (drawTarget === "province") {
      if (draftShape.length < 3 || isLayerLocked("game-provinces")) return;
      pushHistory();
      const province = createProvince(draftShape);
      setProvinces((c) => [...c, province]);
      setDraftShape([]);
      setDrawContinuation(null);
      setSelection({ kind: "province", provinceId: province.id });
      setStatus(`${province.name} 프로빈스를 만들었습니다`);
      return;
    }
    if (draftShape.length < 2) return;
    pushHistory();
    const role = drawTarget;
    const geometryType = role === "coastline" ? "polyline" : role === "river" ? "polyline" : "polyline";
    const mergeContinuation = (current: SourceLayer[]) =>
      current.map((layer) =>
        layer.id !== drawContinuation?.layerId
          ? layer
          : {
              ...layer,
              features: layer.features.map((feature) =>
                feature.id !== drawContinuation.featureId
                  ? feature
                  : {
                      ...feature,
                      geometry: feature.geometry.map((segment, index) =>
                        index !== 0
                          ? segment
                          : drawContinuation.attachTo === "end"
                            ? [...segment, ...draftShape.slice(1)]
                            : [...draftShape.slice(0, -1).reverse(), ...segment],
                      ),
                    },
              ),
            },
      );
    if (role === "coastline") setSourceCoastlines((current) => drawContinuation ? mergeContinuation(current) : upsertManualSourceLayer(current, role, geometryType, draftShape));
    if (role === "river") setSourceRivers((current) => drawContinuation ? mergeContinuation(current) : upsertManualSourceLayer(current, role, geometryType, draftShape));
    if (role === "border") setSourceBorders((current) => drawContinuation ? mergeContinuation(current) : upsertManualSourceLayer(current, role, geometryType, draftShape));
    setDraftShape([]);
    setDrawContinuation(null);
    setStatus(`${drawTargets.find((item) => item.kind === drawTarget)?.label ?? drawTarget} 선을 그렸습니다`);
  };
  const createPlacement = (position: MapCoordinate) => {
    const province = provinceAtCoordinate(position);
    if (placement === "resource") {
      if (isLayerLocked("game-resources")) return setStatus("자원 레이어가 잠겨 있습니다");
      pushHistory();
      const next = { ...createResource(position), provinceId: province?.id };
      setResources((c) => [...c, next]);
      setSelection({ kind: "resource", resourceId: next.id });
      return setStatus("자원을 배치했습니다");
    }
    if (placement === "strategic_point") {
      if (isLayerLocked("game-strategic-points")) return setStatus("전략 거점 레이어가 잠겨 있습니다");
      pushHistory();
      const next = { ...createStrategic(position), provinceId: province?.id };
      setStrategicPoints((c) => [...c, next]);
      setSelection({ kind: "strategic_point", strategicPointId: next.id });
      return setStatus("전략 거점을 배치했습니다");
    }
    if (isLayerLocked("game-settlements")) return setStatus("정착지 레이어가 잠겨 있습니다");
    pushHistory();
    const next = {
      ...createSettlement(placement, position),
      provinceId: province?.id,
      ownerNationId: province?.ownerNationId,
    };
    setSettlements((c) => [...c, next]);
    setSelection({ kind: "settlement", settlementId: next.id });
    setStatus(`${placements.find((item) => item.kind === placement)?.label ?? "거점"}을 배치했습니다`);
  };
  const movePointEntity = (state: SelectionState, position: MapCoordinate) => {
    const province = provinceAtCoordinate(position);
    if (state.kind === "settlement") {
      setSettlements((c) =>
        c.map((x) =>
          x.id === state.settlementId
            ? {
                ...x,
                position,
                provinceId: province?.id,
                ownerNationId: province?.ownerNationId,
              }
            : x,
        ),
      );
    }
    if (state.kind === "resource") {
      setResources((c) =>
        c.map((x) =>
          x.id === state.resourceId ? { ...x, position, provinceId: province?.id } : x,
        ),
      );
    }
    if (state.kind === "strategic_point") {
      setStrategicPoints((c) =>
        c.map((x) =>
          x.id === state.strategicPointId
            ? { ...x, position, provinceId: province?.id }
            : x,
        ),
      );
    }
  };
  const moveProvinceVertex = (provinceId: string, vertexIndex: number, position: MapCoordinate) =>
    setProvinces((c) => c.map((x) => (x.id === provinceId ? { ...x, polygon: x.polygon.map((p, i) => (i === vertexIndex ? position : p)) } : x)));
  const moveSourceFeatureVertex = (
    role: SourceRole,
    layerId: string,
    featureId: string,
    vertexIndex: number,
    position: MapCoordinate,
  ) => {
    const updateLayers = (current: SourceLayer[]) =>
      current.map((layer) =>
        layer.id !== layerId
          ? layer
          : {
              ...layer,
              features: layer.features.map((feature) =>
                feature.id !== featureId
                  ? feature
                  : {
                      ...feature,
                      geometry: feature.geometry.map((segment) =>
                        segment.map((point, index) => (index === vertexIndex ? position : point)),
                      ),
                    },
              ),
            },
      );
    if (role === "coastline") setSourceCoastlines(updateLayers);
    if (role === "river") setSourceRivers(updateLayers);
    if (role === "border") setSourceBorders(updateLayers);
  };
  const insertSourceFeatureVertex = (
    role: SourceRole,
    layerId: string,
    featureId: string,
    segmentIndex: number,
    vertexIndex: number,
    position: MapCoordinate,
  ) => {
    pushHistory();
    const updateLayers = (current: SourceLayer[]) =>
      current.map((layer) =>
        layer.id !== layerId
          ? layer
          : {
              ...layer,
              features: layer.features.map((feature) =>
                feature.id !== featureId
                  ? feature
                  : {
                      ...feature,
                      geometry: feature.geometry.map((segment, currentSegmentIndex) =>
                        currentSegmentIndex !== segmentIndex
                          ? segment
                          : [
                              ...segment.slice(0, vertexIndex + 1),
                              position,
                              ...segment.slice(vertexIndex + 1),
                            ],
                      ),
                    },
              ),
            },
      );
    if (role === "coastline") setSourceCoastlines(updateLayers);
    if (role === "river") setSourceRivers(updateLayers);
    if (role === "border") setSourceBorders(updateLayers);
    setStatus("선 중간에 정점을 추가했습니다");
  };
  const simplifySelectedSourceFeature = () => {
    if (selection.kind !== "source_feature") return;
    pushHistory();
    const updateLayers = (current: SourceLayer[]) =>
      current.map((layer) =>
        layer.id !== selection.layerId
          ? layer
          : {
              ...layer,
              features: layer.features.map((feature) =>
                feature.id !== selection.featureId
                  ? feature
                  : {
                      ...feature,
                      geometry: feature.geometry.map((segment) =>
                        simplifySegment(segment, 6 / Math.max(camera.zoom, 0.25)),
                      ),
                    },
              ),
            },
      );
    if (selection.layerRole === "coastline") setSourceCoastlines(updateLayers);
    if (selection.layerRole === "river") setSourceRivers(updateLayers);
    if (selection.layerRole === "border") setSourceBorders(updateLayers);
    setStatus("선 정점을 간소화했습니다");
  };
  const updateProvince = (patch: Partial<Province>) =>
    selectedProvince && setProvinces((c) => c.map((x) => (x.id === selectedProvince.id ? { ...x, ...patch } : x)));
  const assignProvinceCapital = (provinceId: string, settlementId?: string) =>
    setProvinces((current) =>
      current.map((province) =>
        province.id === provinceId
          ? { ...province, capitalSettlementId: settlementId || undefined }
          : province,
      ),
    );
  const assignNationCapital = (nationId: string, settlementId?: string) =>
    setNations((current) =>
      current.map((nation) =>
        nation.id === nationId
          ? { ...nation, capitalSettlementId: settlementId || undefined }
          : nation,
      ),
    );
  const assignProvinceRegion = (provinceId: string, regionId?: string) => {
    setProvinces((current) =>
      current.map((province) =>
        province.id === provinceId
          ? { ...province, regionId: regionId || undefined }
          : province,
      ),
    );
    setRegions((current) =>
      current.map((region) => ({
        ...region,
        provinceIds:
          region.id === regionId
            ? upsertId(withoutId(region.provinceIds, provinceId), provinceId)
            : withoutId(region.provinceIds, provinceId),
      })),
    );
  };
  const assignProvinceNation = (provinceId: string, nationId?: string) => {
    setProvinces((current) =>
      current.map((province) =>
        province.id === provinceId
          ? { ...province, ownerNationId: nationId || undefined }
          : province,
      ),
    );
    setNations((current) =>
      current.map((nation) => ({
        ...nation,
        ownedProvinceIds:
          nation.id === nationId
            ? upsertId(withoutId(nation.ownedProvinceIds, provinceId), provinceId)
            : withoutId(nation.ownedProvinceIds, provinceId),
      })),
    );
  };
  const addRegion = () => {
    const region = createRegion();
    setRegions((current) => [...current, region]);
    setStatus(`${region.name} 지역을 만들었습니다`);
  };
  const addNation = () => {
    const nation = createNation();
    setNations((current) => [...current, nation]);
    setStatus(`${nation.name} 국가를 만들었습니다`);
  };
  const updateRegion = (regionId: string, patch: Partial<Region>) =>
    setRegions((current) => current.map((region) => (region.id === regionId ? { ...region, ...patch } : region)));
  const updateNation = (nationId: string, patch: Partial<Nation>) =>
    setNations((current) => current.map((nation) => (nation.id === nationId ? { ...nation, ...patch } : nation)));
  const deleteRegion = (regionId: string) => {
    setRegions((current) => current.filter((region) => region.id !== regionId));
    setProvinces((current) =>
      current.map((province) =>
        province.regionId === regionId ? { ...province, regionId: undefined } : province,
      ),
    );
    setStatus("지역을 삭제했습니다");
  };
  const deleteNation = (nationId: string) => {
    setNations((current) => current.filter((nation) => nation.id !== nationId));
    setProvinces((current) =>
      current.map((province) =>
        province.ownerNationId === nationId ? { ...province, ownerNationId: undefined } : province,
      ),
    );
    setSettlements((current) =>
      current.map((settlement) =>
        settlement.ownerNationId === nationId
          ? { ...settlement, ownerNationId: undefined }
          : settlement,
      ),
    );
    setStatus("국가를 삭제했습니다");
  };
  const updateSettlement = (patch: Partial<Settlement>) =>
    selectedSettlement && setSettlements((c) => c.map((x) => (x.id === selectedSettlement.id ? { ...x, ...patch } : x)));
  const updateResource = (patch: Partial<ResourcePoint>) =>
    selectedResource && setResources((c) => c.map((x) => (x.id === selectedResource.id ? { ...x, ...patch } : x)));
  const updateStrategic = (patch: Partial<StrategicPoint>) =>
    selectedStrategic && setStrategicPoints((c) => c.map((x) => (x.id === selectedStrategic.id ? { ...x, ...patch } : x)));

  return (
    <main className="editor-shell">
      <header className="topbar">
        <div><p className="eyebrow">역사 전략 지도 편집기</p><h1>{projectName}</h1></div>
        <nav className="topbar-actions" aria-label="Primary actions">
          <button type="button" onClick={() => { setProjectId(createId("project")); setProjectName(projectNameDefault()); setProjectPath(null); setLastSavedAt(null); setSavedSignature(null); setLayerStates(createDefaultLayerStates()); setSourceCoastlines([]); setSourceRivers([]); setSourceBorders([]); setProvinces([]); setRegions([]); setNations([]); setSettlements([]); setResources([]); setStrategicPoints([]); setDraftShape([]); setSelection({ kind: "none" }); setStatus("새 프로젝트를 만들었습니다"); }}>새로 만들기</button>
          <button type="button" onClick={() => void openProject()}>열기</button>
          <button type="button" onClick={() => void saveProject()}>저장</button>
          <button type="button" onClick={() => void exportGame()}>게임 JSON 내보내기</button>
        </nav>
      </header>
      <section className="workspace">
        <aside className="panel toolbar-panel">
          <div className="panel-header"><h2>작업 패널</h2><span>도구와 레이어</span></div>
          <div className="toolbar-tabs" role="tablist" aria-label="작업 패널 구역">
            <button type="button" className={`inspector-tab${toolbarTab === "edit" ? " is-active" : ""}`} onClick={() => setToolbarTab("edit")}>편집</button>
            <button type="button" className={`inspector-tab${toolbarTab === "layers" ? " is-active" : ""}`} onClick={() => setToolbarTab("layers")}>레이어</button>
          </div>
          <div className="toolbar-sections">
            {toolbarTab === "edit" ? (
              <>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>도구</h2><span>현재 작업 선택</span></div>
                  <div className="tool-list compact-tool-list">{tools.map((item) => <button key={item.tool} type="button" className={`tool-button compact-tool-button${activeTool === item.tool ? " is-active" : ""}`} onClick={() => setActiveTool(item.tool)}><span>{item.name}</span><strong>{item.key}</strong><small>{activeTool === item.tool ? "사용 중" : "선택 가능"}</small></button>)}</div>
                </div>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>브러시 대상</h2><span>같은 브러시, 다른 레이어</span></div>
                  <div className="tool-list compact-tool-list">{drawTargets.map((item) => <button key={item.kind} type="button" className={`tool-button compact-tool-button${drawTarget === item.kind ? " is-active" : ""}`} onClick={() => { setActiveTool("draw"); setDrawTarget(item.kind); }}><span>{item.label}</span><strong>{item.kind === "province" ? "면" : "선"}</strong><small>{drawTarget === item.kind ? "사용 중" : "선택 가능"}</small></button>)}</div>
                </div>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>배치</h2><span>거점 종류</span></div>
                  <div className="tool-config compact-tool-config"><label htmlFor="placement-kind">배치할 항목</label><select id="placement-kind" value={placement} onChange={(e) => setPlacement(e.currentTarget.value as PlacementKind)}>{placements.map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)}</select></div>
                </div>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>보기 모드</h2><span>지도 채움 기준</span></div>
                  <div className="tool-config compact-tool-config"><label htmlFor="view-mode">표시 기준</label><select id="view-mode" value={viewMode} onChange={(e) => setViewMode(e.currentTarget.value as MapViewMode)}>{viewModes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></div>
                </div>
                <div className="section-block"><div className="panel-header compact-header"><h2>가져오기</h2><span>GeoJSON / Shapefile</span></div><div className="stack-buttons compact-import-grid">{imports.map((item) => <button key={item.role} type="button" className="secondary-button compact-import-button" onClick={() => void importLayer(item.role)}>{item.label}</button>)}</div></div>
              </>
            ) : null}
            {toolbarTab === "layers" ? (
              <div className="section-block"><div className="panel-header compact-header"><h2>레이어</h2><span>표시와 잠금</span></div><div className="layer-list compact-layer-list">{layerStates.map((layer) => <div key={layer.id} className="layer-row compact-layer-row"><div><strong>{layer.name}</strong><small>{layer.group === "reference" ? "참조 레이어" : "게임 레이어"}</small></div><div className="layer-actions compact-layer-actions"><button type="button" onClick={() => toggleLayer(layer.id, "visible")}>{layer.visible ? "숨기기" : "보이기"}</button><button type="button" onClick={() => toggleLayer(layer.id, "locked")}>{layer.locked ? "잠금 해제" : "잠그기"}</button><button type="button" onClick={() => toggleLayer(layer.id, "selectable")}>{layer.selectable ? "선택 가능" : "선택 끔"}</button></div></div>)}</div></div>
            ) : null}
          </div>
        </aside>
        <section className="canvas-panel">
          <div className="canvas-panel-header"><div><p className="panel-kicker">지도 화면</p><h2>참조 레이어와 프로빈스 편집</h2></div><div className="canvas-meta"><span>{MAP_WIDTH.toLocaleString()} x {MAP_HEIGHT.toLocaleString()}</span><span>{MAP_BACKGROUND_COLOR}</span></div></div>
          <MapViewport mapWidth={MAP_WIDTH} mapHeight={MAP_HEIGHT} backgroundColor={MAP_BACKGROUND_COLOR} camera={camera} viewMode={viewMode} activeTool={activeTool} drawTarget={drawTarget} activePlacementKind={placement} selection={selection} layerStates={layerStates} sourceCoastlines={sourceCoastlines} sourceRivers={sourceRivers} sourceBorders={sourceBorders} provinces={provinces} nations={nations} settlements={settlements} resources={resources} strategicPoints={strategicPoints} draftProvincePoints={draftShape} onCameraChange={setCamera} onPointerMapMove={setMouse} onSelectionChange={setSelection} onStartDrawStroke={(point, continuation) => { if (drawTarget === "province" && isLayerLocked("game-provinces")) return setStatus("프로빈스 레이어가 잠겨 있습니다"); setDrawContinuation(continuation); setDraftShape([point]); setSelection({ kind: "none" }); setStatus(continuation ? "기존 선에 이어 그리기 시작" : `${drawTargets.find((item) => item.kind === drawTarget)?.label ?? "브러시"} 그리기 시작`); }} onAppendDraftProvinceVertex={(p) => { setDraftShape((c) => [...c, p]); }} onFinalizeProvince={finalizeDraftShape} onCreatePlacement={createPlacement} onMovePointEntity={movePointEntity} onMoveProvinceVertex={moveProvinceVertex} onMoveSourceFeatureVertex={moveSourceFeatureVertex} onInsertSourceFeatureVertex={insertSourceFeatureVertex} />
        </section>
        <aside className="panel inspector-panel">
          <div className="panel-header"><h2>인스펙터</h2><span>{selectionLabel(selection)}</span></div>
          <dl className="inspector-grid">
            <div><dt>프로젝트</dt><dd>{projectPath ?? "저장되지 않음"}</dd></div>
            <div><dt>마지막 저장</dt><dd>{ts(lastSavedAt)}</dd></div>
            <div><dt>임시 브러시</dt><dd>정점 {draftShape.length}개</dd></div>
            <div><dt>마우스 좌표</dt><dd>{fmt(mouse.x)}, {fmt(mouse.y)}</dd></div>
          </dl>
          <div className="inspector-tabs" role="tablist" aria-label="인스펙터 구역">
            <button type="button" className={`inspector-tab${inspectorTab === "selection" ? " is-active" : ""}`} onClick={() => setInspectorTab("selection")}>선택</button>
            <button type="button" className={`inspector-tab${inspectorTab === "world" ? " is-active" : ""}`} onClick={() => setInspectorTab("world")}>월드</button>
            <button type="button" className={`inspector-tab${inspectorTab === "source" ? " is-active" : ""}`} onClick={() => setInspectorTab("source")}>소스</button>
          </div>
          <div className="inspector-form">
            {inspectorTab === "selection" ? (
              <>
                {selectedProvince ? <><label><span>Province name</span><input type="text" value={selectedProvince.name} onChange={(e) => updateProvince({ name: e.currentTarget.value })} /></label><label><span>Admin reference</span><input type="text" value={selectedProvince.adminReferenceName ?? ""} onChange={(e) => updateProvince({ adminReferenceName: e.currentTarget.value || undefined })} /></label><label><span>Region</span><select value={selectedProvince.regionId ?? ""} onChange={(e) => assignProvinceRegion(selectedProvince.id, e.currentTarget.value || undefined)}><option value="">Unassigned</option>{regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></label><label><span>Owner nation</span><select value={selectedProvince.ownerNationId ?? ""} onChange={(e) => assignProvinceNation(selectedProvince.id, e.currentTarget.value || undefined)}><option value="">Unassigned</option>{nations.map((nation) => <option key={nation.id} value={nation.id}>{nation.name}</option>)}</select></label><label><span>Province capital</span><select value={selectedProvince.capitalSettlementId ?? ""} onChange={(e) => assignProvinceCapital(selectedProvince.id, e.currentTarget.value || undefined)}><option value="">Unset</option>{settlements.filter((item) => item.provinceId === selectedProvince.id).map((settlement) => <option key={settlement.id} value={settlement.id}>{settlement.name}</option>)}</select></label><label><span>Terrain profile</span><select value={selectedProvince.terrainProfile ?? ""} onChange={(e) => updateProvince({ terrainProfile: (e.currentTarget.value || undefined) as TerrainKind | undefined })}><option value="">Unset</option>{terrainOptions.map((terrain) => <option key={terrain.value} value={terrain.value}>{terrain.label}</option>)}</select></label><label><span>Notes</span><textarea rows={4} value={selectedProvince.notes ?? ""} onChange={(e) => updateProvince({ notes: e.currentTarget.value || undefined })} /></label><div className="inspector-readout"><span>Vertices</span><strong>{selectedProvince.polygon.length}</strong></div><div className="inspector-readout"><span>Provincial capital</span><strong>{selectedProvinceCapital?.name ?? "Unset"}</strong></div><button type="button" className="danger-button" onClick={deleteSelected}>Delete Province</button></> : null}
                {selectedSettlement ? <><label><span>Settlement name</span><input type="text" value={selectedSettlement.name} onChange={(e) => updateSettlement({ name: e.currentTarget.value })} /></label><label><span>Province</span><select value={selectedSettlement.provinceId ?? ""} onChange={(e) => { const provinceId = e.currentTarget.value || undefined; const province = provinceId ? provinces.find((item) => item.id === provinceId) : undefined; updateSettlement({ provinceId, ownerNationId: province?.ownerNationId }); }}><option value="">Unassigned</option>{provinces.map((province) => <option key={province.id} value={province.id}>{province.name}</option>)}</select></label><label><span>Owner nation</span><select value={selectedSettlement.ownerNationId ?? ""} onChange={(e) => updateSettlement({ ownerNationId: e.currentTarget.value || undefined })}><option value="">Unassigned</option>{nations.map((nation) => <option key={nation.id} value={nation.id}>{nation.name}</option>)}</select></label><div className="inspector-readout"><span>Type</span><strong>{selectedSettlement.type}</strong></div>{selectedSettlementProvince ? <button type="button" className="secondary-button" onClick={() => assignProvinceCapital(selectedSettlementProvince.id, selectedSettlement.id)}>이 프로빈스의 주도로 지정</button> : null}{selectedSettlementNation ? <button type="button" className="secondary-button" onClick={() => assignNationCapital(selectedSettlementNation.id, selectedSettlement.id)}>이 국가의 수도로 지정</button> : null}<button type="button" className="danger-button" onClick={deleteSelected}>Delete Settlement</button></> : null}
                {selectedResource ? <><label><span>Resource name</span><input type="text" value={selectedResource.name} onChange={(e) => updateResource({ name: e.currentTarget.value })} /></label><label><span>Province</span><select value={selectedResource.provinceId ?? ""} onChange={(e) => updateResource({ provinceId: e.currentTarget.value || undefined })}><option value="">Unassigned</option>{provinces.map((province) => <option key={province.id} value={province.id}>{province.name}</option>)}</select></label><label><span>Amount tier</span><input type="number" min={1} value={selectedResource.amountTier} onChange={(e) => updateResource({ amountTier: Number(e.currentTarget.value) || 1 })} /></label><button type="button" className="danger-button" onClick={deleteSelected}>Delete Resource</button></> : null}
                {selectedStrategic ? <><label><span>Strategic point name</span><input type="text" value={selectedStrategic.name} onChange={(e) => updateStrategic({ name: e.currentTarget.value })} /></label><label><span>Province</span><select value={selectedStrategic.provinceId ?? ""} onChange={(e) => updateStrategic({ provinceId: e.currentTarget.value || undefined })}><option value="">Unassigned</option>{provinces.map((province) => <option key={province.id} value={province.id}>{province.name}</option>)}</select></label><label><span>Importance</span><input type="number" min={1} value={selectedStrategic.importance} onChange={(e) => updateStrategic({ importance: Number(e.currentTarget.value) || 1 })} /></label><button type="button" className="danger-button" onClick={deleteSelected}>Delete Strategic Point</button></> : null}
                {selection.kind === "none" ? <p className="inspector-empty">프로빈스나 거점을 선택하면 여기서 편집할 수 있습니다.</p> : null}
              </>
            ) : null}
            {inspectorTab === "world" ? (
              <>
                <label><span>프로젝트 이름</span><input type="text" value={projectName} onChange={(e) => setProjectName(e.currentTarget.value)} /></label>
                <div className="inspector-summary">
                  <div className="inspector-readout"><span>Provinces</span><strong>{provinces.length}</strong></div>
                  <div className="inspector-readout"><span>Regions</span><strong>{regions.length}</strong></div>
                  <div className="inspector-readout"><span>Nations</span><strong>{nations.length}</strong></div>
                </div>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>Regions</h2><span>{regions.length} total</span></div>
                  <div className="stack-buttons">
                    <button type="button" className="secondary-button" onClick={addRegion}>Add Region</button>
                  </div>
                  <div className="entity-list">
                    {regions.map((region) => (
                      <div key={region.id} className="entity-card">
                        <label><span>Region name</span><input type="text" value={region.name} onChange={(e) => updateRegion(region.id, { name: e.currentTarget.value })} /></label>
                        <label><span>Notes</span><textarea rows={2} value={region.notes ?? ""} onChange={(e) => updateRegion(region.id, { notes: e.currentTarget.value || undefined })} /></label>
                        <div className="inspector-readout"><span>Provinces</span><strong>{region.provinceIds.length}</strong></div>
                        <button type="button" className="danger-button" onClick={() => deleteRegion(region.id)}>Delete Region</button>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="section-block">
                  <div className="panel-header compact-header"><h2>Nations</h2><span>{nations.length} total</span></div>
                  <div className="stack-buttons">
                    <button type="button" className="secondary-button" onClick={addNation}>Add Nation</button>
                  </div>
                  <div className="entity-list">
                    {nations.map((nation) => (
                      <div key={nation.id} className="entity-card">
                        <label><span>Nation name</span><input type="text" value={nation.name} onChange={(e) => updateNation(nation.id, { name: e.currentTarget.value })} /></label>
                        <label><span>Color</span><input type="color" value={nation.color} onChange={(e) => updateNation(nation.id, { color: e.currentTarget.value })} /></label>
                        <label><span>Capital</span><select value={nation.capitalSettlementId ?? ""} onChange={(e) => assignNationCapital(nation.id, e.currentTarget.value || undefined)}><option value="">Unset</option>{settlements.filter((item) => item.ownerNationId === nation.id).map((settlement) => <option key={settlement.id} value={settlement.id}>{settlement.name}</option>)}</select></label>
                        <label><span>Notes</span><textarea rows={2} value={nation.notes ?? ""} onChange={(e) => updateNation(nation.id, { notes: e.currentTarget.value || undefined })} /></label>
                        <div className="inspector-readout"><span>Owned provinces</span><strong>{nation.ownedProvinceIds.length}</strong></div>
                        <div className="inspector-readout"><span>Capital</span><strong>{settlements.find((item) => item.id === nation.capitalSettlementId)?.name ?? "Unset"}</strong></div>
                        <button type="button" className="danger-button" onClick={() => deleteNation(nation.id)}>Delete Nation</button>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
            {inspectorTab === "source" ? (
              <>
                {selectedSource ? <><div className="inspector-readout"><span>Source layer</span><strong>{selectedSource.layer.name}</strong></div><div className="inspector-readout"><span>Role</span><strong>{selectedSource.layer.role}</strong></div><div className="source-properties">{Object.entries(selectedSource.feature.properties).map(([key, value]) => <div key={key} className="inspector-readout"><span>{key}</span><strong>{value}</strong></div>)}</div>{selectedSource.layer.id.startsWith("manual-") ? <><div className="stack-buttons"><button type="button" className="secondary-button" onClick={simplifySelectedSourceFeature}>선 간소화</button></div><p className="inspector-empty">선 위를 더블클릭하면 중간에 정점을 추가할 수 있습니다.</p></> : <p className="inspector-empty">가져온 원본 레이어는 현재 읽기 중심입니다.</p>}</> : <p className="inspector-empty">Select an imported coastline, river, or border feature to inspect its source properties.</p>}
              </>
            ) : null}
          </div>
        </aside>
      </section>
      <footer className="statusbar">
        <span>좌표: {fmt(mouse.x)}, {fmt(mouse.y)}</span>
        <span>줌: {Math.round(camera.zoom * 100)}%</span>
        <span>해안선: {sourceCoastlines.length}</span>
        <span>강: {sourceRivers.length}</span>
        <span>국경: {sourceBorders.length}</span>
        <span>프로빈스: {provinces.length}</span>
        <span>지역: {regions.length}</span>
        <span>국가: {nations.length}</span>
        <span>정착지: {settlements.length}</span>
        <span>자원: {resources.length}</span>
        <span>전략 거점: {strategicPoints.length}</span>
        <span>{isDirty ? "저장 안 됨" : "저장됨"}</span>
        <span>{status}</span>
      </footer>
    </main>
  );
}

export default App;
