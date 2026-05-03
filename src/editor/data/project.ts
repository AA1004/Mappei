import type { MapCoordinate } from "../viewport/camera";
import type {
  LayerState,
  Nation,
  Province,
  Region,
  ResourcePoint,
  SourceLayer,
  StrategicPoint,
  Settlement,
} from "./mapTypes";
import { createDefaultLayerStates } from "./mapTypes";

export const PROJECT_VERSION = "0.2.0";
export const GAME_EXPORT_VERSION = "0.1.0";

export type MapProject = {
  version: string;
  projectId: string;
  name: string;
  savedAt: string;
  map: {
    width: number;
    height: number;
    backgroundColor: string;
  };
  layerStates: LayerState[];
  sourceCoastlines: SourceLayer[];
  sourceRivers: SourceLayer[];
  sourceBorders: SourceLayer[];
  provinces: Province[];
  regions: Region[];
  nations: Nation[];
  settlements: Settlement[];
  resources: ResourcePoint[];
  strategicPoints: StrategicPoint[];
};

type LegacyPoint = {
  id: string;
  kind?: string;
  type?: string;
  name?: string;
  position?: MapCoordinate;
};

type LegacyPath = {
  id: string;
  kind?: string;
  type?: string;
  name?: string;
  points?: MapCoordinate[];
};

type LegacyProject = {
  version?: string;
  projectId?: string;
  name?: string;
  savedAt?: string;
  map?: {
    width?: number;
    height?: number;
    backgroundColor?: string;
  };
  points?: LegacyPoint[];
  paths?: LegacyPath[];
};

export type GameExport = {
  version: string;
  map: {
    width: number;
    height: number;
    name: string;
  };
  coastlines: SourceLayer[];
  rivers: SourceLayer[];
  borders: SourceLayer[];
  provinces: Province[];
  regions: Region[];
  nations: Nation[];
  settlements: Settlement[];
  resources: ResourcePoint[];
  strategicPoints: StrategicPoint[];
};

export function serializeProject(project: MapProject) {
  return JSON.stringify(project, null, 2);
}

function isCoordinate(value: unknown): value is MapCoordinate {
  return Boolean(
    value &&
      typeof value === "object" &&
      "x" in value &&
      "y" in value &&
      typeof value.x === "number" &&
      typeof value.y === "number",
  );
}

function migrateLegacyProject(parsed: LegacyProject): MapProject {
  const settlements: Settlement[] = [];
  const resources: ResourcePoint[] = [];
  const strategicPoints: StrategicPoint[] = [];

  for (const point of parsed.points ?? []) {
    const kind = point.kind ?? point.type;
    if (!isCoordinate(point.position)) {
      continue;
    }

    if (kind === "city" || kind === "capital" || kind === "port") {
      settlements.push({
        id: point.id,
        type: kind,
        name: point.name ?? kind,
        position: point.position,
      });
      continue;
    }

    if (kind === "resource") {
      resources.push({
        id: point.id,
        type: "generic_resource",
        name: point.name ?? "Resource",
        position: point.position,
        amountTier: 1,
      });
      continue;
    }

    if (kind === "strategic_point") {
      strategicPoints.push({
        id: point.id,
        type: "generic_strategic_point",
        name: point.name ?? "Strategic Point",
        position: point.position,
        importance: 1,
      });
    }
  }

  const sourceRivers: SourceLayer[] = [];
  const legacyRiverFeatures = (parsed.paths ?? []).filter(
    (path) => (path.kind ?? path.type) === "river" && Array.isArray(path.points),
  );

  if (legacyRiverFeatures.length > 0) {
    sourceRivers.push({
      id: "legacy-rivers",
      name: "Migrated Rivers",
      sourceType: "geojson",
      geometryType: "polyline",
      role: "river",
      features: legacyRiverFeatures.map((path) => ({
        id: path.id,
        properties: {
          name: path.name ?? "River",
          migratedFrom: "legacy-paths",
        },
        geometry: [path.points ?? []],
      })),
    });
  }

  return {
    version: PROJECT_VERSION,
    projectId: parsed.projectId ?? "legacy-project",
    name: parsed.name ?? "Migrated Project",
    savedAt: parsed.savedAt ?? new Date().toISOString(),
    map: {
      width: parsed.map?.width ?? 4096,
      height: parsed.map?.height ?? 2048,
      backgroundColor: parsed.map?.backgroundColor ?? "#d8c9a3",
    },
    layerStates: createDefaultLayerStates(),
    sourceCoastlines: [],
    sourceRivers,
    sourceBorders: [],
    provinces: [],
    regions: [],
    nations: [],
    settlements,
    resources,
    strategicPoints,
  };
}

export function deserializeProject(raw: string): MapProject {
  const parsed = JSON.parse(raw) as Partial<MapProject> & LegacyProject;

  if (
    parsed &&
    Array.isArray(parsed.sourceCoastlines) &&
    Array.isArray(parsed.sourceRivers) &&
    Array.isArray(parsed.sourceBorders) &&
    Array.isArray(parsed.provinces) &&
    Array.isArray(parsed.regions) &&
    Array.isArray(parsed.nations) &&
    Array.isArray(parsed.settlements) &&
    Array.isArray(parsed.resources) &&
    Array.isArray(parsed.strategicPoints)
  ) {
    return {
      version: typeof parsed.version === "string" ? parsed.version : PROJECT_VERSION,
      projectId: typeof parsed.projectId === "string" ? parsed.projectId : "project",
      name: typeof parsed.name === "string" ? parsed.name : "Untitled Project",
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date().toISOString(),
      map: {
        width: parsed.map?.width ?? 4096,
        height: parsed.map?.height ?? 2048,
        backgroundColor: parsed.map?.backgroundColor ?? "#d8c9a3",
      },
      layerStates: Array.isArray(parsed.layerStates)
        ? parsed.layerStates
        : createDefaultLayerStates(),
      sourceCoastlines: parsed.sourceCoastlines,
      sourceRivers: parsed.sourceRivers,
      sourceBorders: parsed.sourceBorders,
      provinces: parsed.provinces,
      regions: parsed.regions,
      nations: parsed.nations,
      settlements: parsed.settlements,
      resources: parsed.resources,
      strategicPoints: parsed.strategicPoints,
    };
  }

  if (Array.isArray(parsed.points) || Array.isArray(parsed.paths)) {
    return migrateLegacyProject(parsed);
  }

  throw new Error("Invalid project file.");
}

export function createGameExport(project: MapProject): GameExport {
  return {
    version: GAME_EXPORT_VERSION,
    map: {
      width: project.map.width,
      height: project.map.height,
      name: project.name,
    },
    coastlines: project.sourceCoastlines,
    rivers: project.sourceRivers,
    borders: project.sourceBorders,
    provinces: project.provinces,
    regions: project.regions,
    nations: project.nations,
    settlements: project.settlements,
    resources: project.resources,
    strategicPoints: project.strategicPoints,
  };
}

export function serializeGameExport(project: MapProject) {
  return JSON.stringify(createGameExport(project), null, 2);
}
