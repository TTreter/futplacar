use crate::models::ObsConfig;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use uuid::Uuid;

/// Lightweight OBS WebSocket v5 client (no heavy external wrapper needed).
pub async fn send_obs_request(
    cfg: &ObsConfig,
    request_type: &str,
    request_data: Value,
) -> Result<Value, String> {
    let url = format!("ws://{}:{}", cfg.host, cfg.port);
    let (mut ws, _) = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        connect_async(&url),
    )
    .await
    .map_err(|_| format!("Timeout ao conectar ao OBS em {url}"))?
    .map_err(|e| format!("Erro ao conectar ao OBS ({url}): {e}"))?;

    // 1. Read Hello (op: 0)
    let hello = read_json(&mut ws).await?;
    let op = hello.get("op").and_then(|v| v.as_u64()).unwrap_or(99);
    if op != 0 {
        return Err(format!("Resposta inesperada do OBS (op={op})"));
    }

    let mut identify_d = json!({ "rpcVersion": 1 });
    if let Some(auth) = hello.pointer("/d/authentication") {
        let challenge = auth
            .get("challenge")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let salt = auth
            .get("salt")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let auth_str = compute_obs_auth(&cfg.password, salt, challenge);
        identify_d["authentication"] = json!(auth_str);
    }

    // 2. Send Identify (op: 1)
    ws.send(Message::Text(
        json!({ "op": 1, "d": identify_d }).to_string().into(),
    ))
    .await
    .map_err(|e| e.to_string())?;

    // 3. Read Identified (op: 2)
    let identified = read_json(&mut ws).await?;
    if identified.get("op").and_then(|v| v.as_u64()) != Some(2) {
        return Err("Falha na autenticação com OBS WebSocket (verifique a senha)".to_string());
    }

    // 4. Send Request (op: 6)
    let req_id = Uuid::new_v4().to_string();
    let req_msg = json!({
        "op": 6,
        "d": {
            "requestType": request_type,
            "requestId": req_id,
            "requestData": request_data
        }
    });
    ws.send(Message::Text(req_msg.to_string().into()))
        .await
        .map_err(|e| e.to_string())?;

    // 5. Wait for RequestResponse (op: 7)
    for _ in 0..8 {
        let msg = read_json(&mut ws).await?;
        if msg.get("op").and_then(|v| v.as_u64()) == Some(7)
            && msg.pointer("/d/requestId").and_then(|v| v.as_str()) == Some(req_id.as_str())
        {
            let ok = msg
                .pointer("/d/requestStatus/result")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if ok {
                return Ok(msg
                    .pointer("/d/responseData")
                    .cloned()
                    .unwrap_or_else(|| json!({})));
            } else {
                let comment = msg
                    .pointer("/d/requestStatus/comment")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Erro desconhecido no OBS");
                return Err(comment.to_string());
            }
        }
    }

    Err("Sem resposta do OBS para o comando".to_string())
}

async fn read_json(
    ws: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) -> Result<Value, String> {
    while let Some(frame) = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next())
        .await
        .map_err(|_| "Timeout aguardando resposta do OBS".to_string())?
    {
        let msg = frame.map_err(|e| e.to_string())?;
        if let Message::Text(txt) = msg {
            return serde_json::from_str(&txt).map_err(|e| e.to_string());
        }
    }
    Err("Conexão OBS encerrada".to_string())
}

fn compute_obs_auth(password: &str, salt: &str, challenge: &str) -> String {
    let mut h1 = Sha256::new();
    h1.update(password.as_bytes());
    h1.update(salt.as_bytes());
    let secret = base64::engine::general_purpose::STANDARD.encode(h1.finalize());

    let mut h2 = Sha256::new();
    h2.update(secret.as_bytes());
    h2.update(challenge.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(h2.finalize())
}

pub async fn switch_scene(cfg: &ObsConfig, scene_name: &str) -> Result<(), String> {
    if scene_name.trim().is_empty() {
        return Ok(());
    }
    send_obs_request(
        cfg,
        "SetCurrentProgramScene",
        json!({ "sceneName": scene_name }),
    )
    .await?;
    Ok(())
}

pub async fn save_replay_buffer(cfg: &ObsConfig) -> Result<(), String> {
    send_obs_request(cfg, "SaveReplayBuffer", json!({})).await?;
    Ok(())
}

pub async fn test_connection(cfg: &ObsConfig) -> Result<Value, String> {
    send_obs_request(cfg, "GetVersion", json!({})).await
}
