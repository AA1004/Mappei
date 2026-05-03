use geojson::{GeoJson, Geometry, Value as GeoJsonValue};
use rfd::FileDialog;
use serde::Serialize;
use shapefile::dbase::{FieldValue, Record};
use shapefile::{PolygonRing, Reader, Shape};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveTextFileResult {
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenProjectResult {
    path: String,
    contents: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CoordinateDto {
    x: f64,
    y: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedFeature {
    id: String,
    properties: BTreeMap<String, String>,
    geometry: Vec<Vec<CoordinateDto>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedVectorLayer {
    id: String,
    name: String,
    source_type: String,
    geometry_type: String,
    role: String,
    source_path: String,
    features: Vec<ImportedFeature>,
}

fn normalize_display_path(path: PathBuf) -> String {
    path.to_string_lossy().to_string()
}

fn create_id(prefix: &str) -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    format!("{prefix}_{timestamp}")
}

fn coordinate_from_slice(value: &[f64]) -> Option<CoordinateDto> {
    if value.len() < 2 {
        return None;
    }

    Some(CoordinateDto {
        x: value[0],
        y: value[1],
    })
}

fn convert_geojson_geometry(geometry: &Geometry) -> Result<(String, Vec<Vec<CoordinateDto>>), String> {
    match &geometry.value {
        GeoJsonValue::LineString(points) => Ok((
            "polyline".to_string(),
            vec![points
                .iter()
                .filter_map(|point| coordinate_from_slice(point))
                .collect()],
        )),
        GeoJsonValue::MultiLineString(lines) => Ok((
            "polyline".to_string(),
            lines.iter()
                .map(|line| {
                    line.iter()
                        .filter_map(|point| coordinate_from_slice(point))
                        .collect()
                })
                .collect(),
        )),
        GeoJsonValue::Polygon(rings) => Ok((
            "polygon".to_string(),
            rings.iter()
                .map(|ring| {
                    ring.iter()
                        .filter_map(|point| coordinate_from_slice(point))
                        .collect()
                })
                .collect(),
        )),
        GeoJsonValue::MultiPolygon(polygons) => Ok((
            "polygon".to_string(),
            polygons
                .iter()
                .flat_map(|polygon| polygon.iter())
                .map(|ring| {
                    ring.iter()
                        .filter_map(|point| coordinate_from_slice(point))
                        .collect()
                })
                .collect(),
        )),
        _ => Err("Only polyline and polygon GeoJSON geometries are supported.".to_string()),
    }
}

fn convert_geojson(path: &Path, role: &str) -> Result<ImportedVectorLayer, String> {
    let raw = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let geojson = raw.parse::<GeoJson>().map_err(|error| error.to_string())?;

    let mut features = Vec::<ImportedFeature>::new();
    let mut geometry_type: Option<String> = None;

    let collect_feature = |geometry: &Geometry,
                           properties: BTreeMap<String, String>,
                           index: usize,
                           features: &mut Vec<ImportedFeature>,
                           geometry_type: &mut Option<String>|
     -> Result<(), String> {
        let (next_geometry_type, geometry) = convert_geojson_geometry(geometry)?;
        if let Some(existing) = geometry_type {
            if existing != &next_geometry_type {
                return Err("Mixed geometry categories are not supported in one imported layer.".to_string());
            }
        } else {
            *geometry_type = Some(next_geometry_type);
        }

        features.push(ImportedFeature {
            id: format!("feature_{index}"),
            properties,
            geometry,
        });

        Ok(())
    };

    match geojson {
        GeoJson::FeatureCollection(collection) => {
            for (index, feature) in collection.features.iter().enumerate() {
                let Some(geometry) = &feature.geometry else {
                    continue;
                };

                let properties = feature
                    .properties
                    .clone()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(key, value)| {
                        let next_value = value
                            .as_str()
                            .map(ToString::to_string)
                            .unwrap_or_else(|| value.to_string());
                        (key, next_value)
                    })
                    .collect();

                collect_feature(geometry, properties, index, &mut features, &mut geometry_type)?;
            }
        }
        GeoJson::Feature(feature) => {
            let Some(geometry) = &feature.geometry else {
                return Err("The selected GeoJSON feature has no geometry.".to_string());
            };

            let properties = feature
                .properties
                .unwrap_or_default()
                .into_iter()
                .map(|(key, value)| {
                    let next_value = value
                        .as_str()
                        .map(ToString::to_string)
                        .unwrap_or_else(|| value.to_string());
                    (key, next_value)
                })
                .collect();

            collect_feature(geometry, properties, 0, &mut features, &mut geometry_type)?;
        }
        GeoJson::Geometry(geometry) => {
            collect_feature(&geometry, BTreeMap::new(), 0, &mut features, &mut geometry_type)?;
        }
    }

    Ok(ImportedVectorLayer {
        id: create_id("source"),
        name: path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("Imported Layer")
            .to_string(),
        source_type: "geojson".to_string(),
        geometry_type: geometry_type.unwrap_or_else(|| "polyline".to_string()),
        role: role.to_string(),
        source_path: normalize_display_path(path.to_path_buf()),
        features,
    })
}

fn map_record_properties(record: Record) -> BTreeMap<String, String> {
    record
        .into_iter()
        .map(|(key, value)| {
            let mapped = match value {
                FieldValue::Character(Some(inner)) => inner,
                FieldValue::Character(None) => String::new(),
                FieldValue::Numeric(Some(inner)) => inner.to_string(),
                FieldValue::Numeric(None) => String::new(),
                FieldValue::Logical(Some(inner)) => inner.to_string(),
                FieldValue::Logical(None) => String::new(),
                FieldValue::Date(Some(inner)) => inner.to_string(),
                FieldValue::Date(None) => String::new(),
                FieldValue::Float(Some(inner)) => inner.to_string(),
                FieldValue::Float(None) => String::new(),
                FieldValue::Integer(inner) => inner.to_string(),
                FieldValue::Currency(inner) => inner.to_string(),
                FieldValue::DateTime(inner) => format!("{inner:?}"),
                FieldValue::Double(inner) => inner.to_string(),
                FieldValue::Memo(inner) => inner,
            };
            (key, mapped)
        })
        .collect()
}

fn map_polyline_parts(points: &[shapefile::Point]) -> Vec<CoordinateDto> {
    points
        .iter()
        .map(|point| CoordinateDto {
            x: point.x,
            y: point.y,
        })
        .collect()
}

fn map_polyline_parts_m(points: &[shapefile::PointM]) -> Vec<CoordinateDto> {
    points
        .iter()
        .map(|point| CoordinateDto {
            x: point.x,
            y: point.y,
        })
        .collect()
}

fn map_polyline_parts_z(points: &[shapefile::PointZ]) -> Vec<CoordinateDto> {
    points
        .iter()
        .map(|point| CoordinateDto {
            x: point.x,
            y: point.y,
        })
        .collect()
}

fn convert_shape(shape: Shape) -> Result<(String, Vec<Vec<CoordinateDto>>), String> {
    match shape {
        Shape::Polyline(polyline) => Ok((
            "polyline".to_string(),
            polyline
                .parts()
                .iter()
                .map(|part| map_polyline_parts(part))
                .collect(),
        )),
        Shape::PolylineM(polyline) => Ok((
            "polyline".to_string(),
            polyline
                .parts()
                .iter()
                .map(|part| map_polyline_parts_m(part))
                .collect(),
        )),
        Shape::PolylineZ(polyline) => Ok((
            "polyline".to_string(),
            polyline
                .parts()
                .iter()
                .map(|part| map_polyline_parts_z(part))
                .collect(),
        )),
        Shape::Polygon(polygon) => Ok((
            "polygon".to_string(),
            polygon
                .rings()
                .iter()
                .map(|ring| match ring {
                    PolygonRing::Outer(points) | PolygonRing::Inner(points) => map_polyline_parts(points),
                })
                .collect(),
        )),
        Shape::PolygonM(polygon) => Ok((
            "polygon".to_string(),
            polygon
                .rings()
                .iter()
                .map(|ring| match ring {
                    PolygonRing::Outer(points) | PolygonRing::Inner(points) => {
                        map_polyline_parts_m(points)
                    }
                })
                .collect(),
        )),
        Shape::PolygonZ(polygon) => Ok((
            "polygon".to_string(),
            polygon
                .rings()
                .iter()
                .map(|ring| match ring {
                    PolygonRing::Outer(points) | PolygonRing::Inner(points) => {
                        map_polyline_parts_z(points)
                    }
                })
                .collect(),
        )),
        _ => Err("Only polyline and polygon shapefiles are supported.".to_string()),
    }
}

fn convert_shapefile(path: &Path, role: &str) -> Result<ImportedVectorLayer, String> {
    let mut reader = Reader::from_path(path).map_err(|error| error.to_string())?;
    let mut features = Vec::<ImportedFeature>::new();
    let mut geometry_type: Option<String> = None;

    for (index, entry) in reader.iter_shapes_and_records().enumerate() {
        let (shape, record) = entry.map_err(|error| error.to_string())?;
        let (next_geometry_type, geometry) = convert_shape(shape)?;

        if let Some(existing) = &geometry_type {
            if existing != &next_geometry_type {
                return Err("Mixed geometry categories are not supported in one shapefile layer.".to_string());
            }
        } else {
            geometry_type = Some(next_geometry_type);
        }

        features.push(ImportedFeature {
            id: format!("feature_{index}"),
            properties: map_record_properties(record),
            geometry,
        });
    }

    Ok(ImportedVectorLayer {
        id: create_id("source"),
        name: path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("Imported Layer")
            .to_string(),
        source_type: "shapefile".to_string(),
        geometry_type: geometry_type.unwrap_or_else(|| "polyline".to_string()),
        role: role.to_string(),
        source_path: normalize_display_path(path.to_path_buf()),
        features,
    })
}

#[tauri::command]
fn save_text_file(
    payload: String,
    current_path: Option<String>,
    suggested_name: Option<String>,
    filter_name: Option<String>,
    extension: Option<String>,
) -> Result<SaveTextFileResult, String> {
    let path = if let Some(existing) = current_path {
        PathBuf::from(existing)
    } else {
        let filter_name = filter_name.unwrap_or_else(|| "Text File".to_string());
        let extension = extension.unwrap_or_else(|| "txt".to_string());
        FileDialog::new()
            .add_filter(filter_name.as_str(), &[extension.as_str()])
            .set_file_name(suggested_name.as_deref().unwrap_or("output.txt"))
            .save_file()
            .ok_or_else(|| "Save cancelled".to_string())?
    };

    fs::write(&path, payload).map_err(|error| error.to_string())?;

    Ok(SaveTextFileResult {
        path: normalize_display_path(path),
    })
}

#[tauri::command]
fn open_project() -> Result<Option<OpenProjectResult>, String> {
    let Some(path) = FileDialog::new()
        .add_filter("Grand Map Project", &["gmapproj"])
        .pick_file()
    else {
        return Ok(None);
    };

    let contents = fs::read_to_string(&path).map_err(|error| error.to_string())?;

    Ok(Some(OpenProjectResult {
        path: normalize_display_path(path),
        contents,
    }))
}

#[tauri::command]
fn import_vector_layer(role: String) -> Result<Option<ImportedVectorLayer>, String> {
    let Some(path) = FileDialog::new()
        .add_filter("Vector Layer", &["geojson", "json", "shp"])
        .pick_file()
    else {
        return Ok(None);
    };

    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
        .unwrap_or_default();

    let imported = match extension.as_str() {
        "geojson" | "json" => convert_geojson(&path, role.as_str())?,
        "shp" => convert_shapefile(&path, role.as_str())?,
        _ => return Err("Unsupported vector format.".to_string()),
    };

    Ok(Some(imported))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            save_text_file,
            open_project,
            import_vector_layer
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
