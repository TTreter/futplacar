use crate::models::{MatchState, SavedTeam, ServerInfo, TeamSide};
use crate::obs;
use crate::state::{AppState, ClientAction};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Multipart, Path, Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{delete, get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use qrcode::{render::svg, QrCode};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

#[derive(RustEmbed)]
#[folder = "../web"]
struct WebAssets;

pub fn build_router(state: Arc<AppState>) -> Router {
    let uploads_service = ServeDir::new(state.storage.uploads_dir.clone());

    Router::new()
        .route("/", get(|| async { Redirect::temporary("/control") }))
        // Overlay routes (all layers or individual OBS sources)
        .route("/overlay", get(serve_overlay_html))
        .route("/overlay/", get(serve_overlay_html))
        .route("/overlay/scorebug", get(serve_overlay_html))
        .route("/overlay/lower-third", get(serve_overlay_html))
        .route("/overlay/stats", get(serve_overlay_html))
        .route("/overlay/sponsors", get(serve_overlay_html))
        .route("/overlay/{*path}", get(serve_overlay_asset))
        // Control panel routes
        .route("/control", get(serve_control_html))
        .route("/control/", get(serve_control_html))
        .route("/control/{*path}", get(serve_control_asset))
        // Offline embedded fonts
        .route("/fonts/{*path}", get(serve_font_asset))
        // WebSocket
        .route("/ws", get(ws_handler))
        // REST API (Control Panel + Stream Deck / Bitfocus Companion)
        .route("/api/info", get(api_info))
        .route("/api/state", get(api_get_state))
        .route("/api/action", post(api_action))
        .route("/api/goal/home", post(api_quick_goal_home))
        .route("/api/goal/away", post(api_quick_goal_away))
        .route("/api/clock/toggle", post(api_clock_toggle))
        .route("/api/clock/reset", post(api_clock_reset))
        .route("/api/undo", post(api_undo))
        .route("/api/redo", post(api_redo))
        .route("/api/upload", post(api_upload))
        .route("/api/teams", get(api_list_teams).post(api_upsert_team))
        .route("/api/teams/{id}", delete(api_delete_team))
        .route("/api/export/summary", get(api_export_summary))
        .route("/api/export/youtube", get(api_export_youtube))
        .route("/api/qr", get(api_qr_svg))
        .route("/api/obs/test", post(api_obs_test))
        .route("/api/obs/scene", post(api_obs_scene))
        .route("/api/obs/replay", post(api_obs_replay))
        // Uploaded images
        .nest_service("/uploads", uploads_service)
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any),
        )
        .with_state(state)
}

fn serve_embedded(path: &str) -> Response {
    match WebAssets::get(path) {
        Some(content) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref())], content.data).into_response()
        }
        None => (StatusCode::NOT_FOUND, "Not Found").into_response(),
    }
}

async fn serve_overlay_html() -> Response {
    serve_embedded("overlay/index.html")
}

async fn serve_overlay_asset(Path(path): Path<String>) -> Response {
    serve_embedded(&format!("overlay/{path}"))
}

async fn serve_control_html() -> Response {
    serve_embedded("control/index.html")
}

async fn serve_control_asset(Path(path): Path<String>) -> Response {
    serve_embedded(&format!("control/{path}"))
}

async fn serve_font_asset(Path(path): Path<String>) -> Response {
    serve_embedded(&format!("fonts/{path}"))
}

fn check_pin(state: &AppState, headers: &HeaderMap, query_pin: Option<&str>) -> Result<(), Response> {
    let required = state.match_state.read().unwrap().pin.clone();
    if let Some(req_pin) = required {
        let provided = headers
            .get("x-futplacar-pin")
            .and_then(|v| v.to_str().ok())
            .or(query_pin);
        if provided != Some(req_pin.as_str()) {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "PIN inválido ou ausente", "pin_required": true })),
            )
                .into_response());
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct PinQuery {
    pin: Option<String>,
}

async fn api_info(State(state): State<Arc<AppState>>) -> Json<ServerInfo> {
    Json(state.server_info.read().unwrap().clone())
}

async fn api_get_state(State(state): State<Arc<AppState>>) -> Json<MatchState> {
    Json(state.match_state.read().unwrap().clone())
}

async fn api_action(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(action): Json<ClientAction>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(action) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_quick_goal_home(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::Goal {
        team: TeamSide::Home,
        delta: 1,
        player_name: None,
        player_number: None,
        assist_name: None,
        kind: None,
        animate: true,
    }) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_quick_goal_away(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::Goal {
        team: TeamSide::Away,
        delta: 1,
        player_name: None,
        player_number: None,
        assist_name: None,
        kind: None,
        animate: true,
    }) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_clock_toggle(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::ClockToggle) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_clock_reset(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::ClockReset) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_undo(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::Undo) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_redo(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.apply(ClientAction::Redo) {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_upload(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    mut multipart: Multipart,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    while let Ok(Some(field)) = multipart.next_field().await {
        let file_name = field
            .file_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "upload.png".to_string());
        if let Ok(bytes) = field.bytes().await {
            if bytes.len() > 10 * 1024 * 1024 {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({ "error": "Arquivo excede 10MB" })),
                )
                    .into_response();
            }
            match state.storage.save_upload(&file_name, &bytes) {
                Ok(url) => return Json(json!({ "url": url })).into_response(),
                Err(e) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e })))
                        .into_response()
                }
            }
        }
    }
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": "Nenhum arquivo enviado" })),
    )
        .into_response()
}

async fn api_list_teams(State(state): State<Arc<AppState>>) -> Response {
    match state.storage.list_teams() {
        Ok(teams) => Json(teams).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_upsert_team(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(mut team): Json<SavedTeam>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    if team.id.trim().is_empty() {
        team.id = uuid::Uuid::new_v4().to_string();
    }
    match state.storage.upsert_team(&team) {
        Ok(_) => Json(team).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_delete_team(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    match state.storage.delete_team(&id) {
        Ok(_) => Json(json!({ "deleted": id })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_export_summary(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let md = state.export_summary_markdown();
    ([(header::CONTENT_TYPE, "text/markdown; charset=utf-8")], md)
}

async fn api_export_youtube(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let txt = state.export_youtube_chapters();
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], txt)
}

#[derive(Deserialize)]
struct QrQuery {
    text: String,
}

async fn api_qr_svg(Query(q): Query<QrQuery>) -> Response {
    match QrCode::new(q.text.as_bytes()) {
        Ok(code) => {
            let image = code
                .render::<svg::Color>()
                .min_dimensions(180, 180)
                .quiet_zone(true)
                .dark_color(svg::Color("#0f172a"))
                .light_color(svg::Color("#ffffff"))
                .build();
            ([(header::CONTENT_TYPE, "image/svg+xml")], image).into_response()
        }
        Err(_) => (StatusCode::BAD_REQUEST, Html("QR inválido")).into_response(),
    }
}

async fn api_obs_test(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    let cfg = state.match_state.read().unwrap().obs.clone();
    match obs::test_connection(&cfg).await {
        Ok(v) => Json(json!({ "ok": true, "version": v })).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
struct ObsSceneReq {
    scene: String,
}

async fn api_obs_scene(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
    Json(req): Json<ObsSceneReq>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    let cfg = state.match_state.read().unwrap().obs.clone();
    match obs::switch_scene(&cfg, &req.scene).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_obs_replay(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<PinQuery>,
) -> Response {
    if let Err(resp) = check_pin(&state, &headers, q.pin.as_deref()) {
        return resp;
    }
    let cfg = state.match_state.read().unwrap().obs.clone();
    match obs::save_replay_buffer(&cfg).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: Arc<AppState>) {
    let (mut sender, mut receiver) = socket.split();

    // Send initial full state immediately
    if let Ok(text) = serde_json::to_string(&state.snapshot_message()) {
        if sender.send(Message::Text(text.into())).await.is_err() {
            return;
        }
    }

    let mut rx = state.tx.subscribe();
    let send_task = tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if let Ok(text) = serde_json::to_string(&msg) {
                if sender.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    // Keep connection alive & ignore client text (mutations go via authenticated REST /api/action)
    while let Some(Ok(msg)) = receiver.next().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }

    send_task.abort();
}
