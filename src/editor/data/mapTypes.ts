import type { MapCoordinate } from "../viewport/camera";

export type ID = string;

export type EditorTool = "select" | "province" | "point";

export type SourceRole = "coastline" | "river" | "border";
export type SourceType = "geojson" | "shapefile";
export type GeometryType = "polyline" | "polygon";

export type SourceFeature = {
  id: ID;
  properties: Record<string, string>;
  geometry: MapCoordinate[][];
};

export type SourceLayer = {
  id: ID;
  name: string;
  sourceType: SourceType;
  geometryType: GeometryType;
  role: SourceRole;
  sourcePath?: string;
  features: SourceFeature[];
};

export type LayerState = {
  id: string;
  name: string;
  group: "reference" | "game";
  visible: boolean;
  locked: boolean;
  selectable: boolean;
  opacity: number;
};

export type TerrainKind =
  | "plains"
  | "farmland"
  | "forest"
  | "hills"
  | "mountains"
  | "desert"
  | "marsh"
  | "steppe";

export type MapViewMode = "nation" | "terrain";

export type Province = {
  id: ID;
  name: string;
  polygon: MapCoordinate[];
  adminReferenceName?: string;
  regionId?: ID;
  ownerNationId?: ID;
  capitalSettlementId?: ID;
  terrainProfile?: TerrainKind;
  notes?: string;
};

export type Region = {
  id: ID;
  name: string;
  provinceIds: ID[];
  notes?: string;
};

export type Nation = {
  id: ID;
  name: string;
  color: string;
  ownedProvinceIds: ID[];
  capitalSettlementId?: ID;
  notes?: string;
};

export type SettlementType = "city" | "capital" | "port";

export type Settlement = {
  id: ID;
  type: SettlementType;
  name: string;
  position: MapCoordinate;
  provinceId?: ID;
  ownerNationId?: ID;
  notes?: string;
};

export type ResourcePoint = {
  id: ID;
  type: "generic_resource";
  name: string;
  position: MapCoordinate;
  provinceId?: ID;
  amountTier: number;
  notes?: string;
};

export type StrategicPoint = {
  id: ID;
  type: "generic_strategic_point";
  name: string;
  position: MapCoordinate;
  provinceId?: ID;
  importance: number;
  notes?: string;
};

export type PlacementKind =
  | "city"
  | "capital"
  | "port"
  | "resource"
  | "strategic_point";

export type SelectionState =
  | { kind: "none" }
  | { kind: "source_feature"; layerRole: SourceRole; layerId: ID; featureId: ID }
  | { kind: "province"; provinceId: ID }
  | { kind: "settlement"; settlementId: ID }
  | { kind: "resource"; resourceId: ID }
  | { kind: "strategic_point"; strategicPointId: ID };

export const REFERENCE_LAYER_IDS = {
  coastlines: "reference-coastlines",
  rivers: "reference-rivers",
  borders: "reference-borders",
} as const;

export const GAME_LAYER_IDS = {
  provinces: "game-provinces",
  regions: "game-regions",
  nations: "game-nations",
  settlements: "game-settlements",
  resources: "game-resources",
  strategicPoints: "game-strategic-points",
} as const;

export function createDefaultLayerStates(): LayerState[] {
  return [
    {
      id: REFERENCE_LAYER_IDS.coastlines,
      name: "Coastlines",
      group: "reference",
      visible: true,
      locked: true,
      selectable: true,
      opacity: 1,
    },
    {
      id: REFERENCE_LAYER_IDS.rivers,
      name: "Rivers",
      group: "reference",
      visible: true,
      locked: true,
      selectable: true,
      opacity: 1,
    },
    {
      id: REFERENCE_LAYER_IDS.borders,
      name: "Borders",
      group: "reference",
      visible: true,
      locked: true,
      selectable: true,
      opacity: 1,
    },
    {
      id: GAME_LAYER_IDS.provinces,
      name: "Provinces",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 0.92,
    },
    {
      id: GAME_LAYER_IDS.regions,
      name: "Regions",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 0.8,
    },
    {
      id: GAME_LAYER_IDS.nations,
      name: "Nations",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 0.75,
    },
    {
      id: GAME_LAYER_IDS.settlements,
      name: "Settlements",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 1,
    },
    {
      id: GAME_LAYER_IDS.resources,
      name: "Resources",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 1,
    },
    {
      id: GAME_LAYER_IDS.strategicPoints,
      name: "Strategic Points",
      group: "game",
      visible: true,
      locked: false,
      selectable: true,
      opacity: 1,
    },
  ];
}
