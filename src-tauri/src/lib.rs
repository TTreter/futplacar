pub mod mdns;
pub mod models;
pub mod obs;
pub mod server;
pub mod state;
pub mod storage;

use crate::mdns::MdnsHandle;
use crate::models::ServerInfo;
use crate::server::build_router;
use crate::state::AppState;
use crate::storage::Storage;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing::{info, warn};

pub struct BootstrappedServer {
    pub state: Arc<AppState>,
    pub port: u16,
    pub _mdns: MdnsHandle,
}

fn format_url(host: &str, port: u16, path: &str) -> String {
    if port == 80 {
        format!("http://{host}{path}")
    } else {
        format!("http://{host}:{port}{path}")
    }
}

pub async fn start_backend(data_dir: PathBuf) -> Result<BootstrappedServer, String> {
    let storage = Arc::new(Storage::open(&data_dir)?);

    // Try port 80 first for clean http://futplacar.local/overlay, fallback to 8080..8090
    let candidate_ports: Vec<u16> = std::env::var("FUTPLACAR_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .map(|p| vec![p])
        .unwrap_or_else(|| vec![80, 8080, 8081, 8082, 8088, 9090]);

    let mut listener_opt = None;
    let mut chosen_port = 8080u16;
    for port in candidate_ports {
        let addr = SocketAddr::from(([0, 0, 0, 0], port));
        match TcpListener::bind(addr).await {
            Ok(l) => {
                chosen_port = port;
                listener_opt = Some(l);
                break;
            }
            Err(e) => {
                warn!("Porta {port} indisponível: {e}");
            }
        }
    }

    let listener = listener_opt.ok_or_else(|| "Nenhuma porta HTTP disponível".to_string())?;
    let local_ip = local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());

    let mdns = MdnsHandle::start(chosen_port, &local_ip);
    let mdns_host = "futplacar.local".to_string();

    let initial_pin_enabled = storage
        .load_match_state()
        .and_then(|s| s.pin)
        .is_some();

    let server_info = ServerInfo {
        port: chosen_port,
        mdns_host: mdns_host.clone(),
        mdns_active: mdns.active,
        local_ip: local_ip.clone(),
        overlay_url: format_url(&mdns_host, chosen_port, "/overlay"),
        overlay_ip_url: format_url(&local_ip, chosen_port, "/overlay"),
        control_url: format_url(&mdns_host, chosen_port, "/control"),
        control_ip_url: format_url(&local_ip, chosen_port, "/control"),
        pin_enabled: initial_pin_enabled,
    };

    info!("FutPlacar Overlay: {}", server_info.overlay_url);
    info!("FutPlacar Controle: {} (ou {})", server_info.control_url, server_info.control_ip_url);

    let app_state = Arc::new(AppState::new(storage, server_info));
    let router = build_router(app_state.clone());

    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, router).await {
            warn!("Servidor HTTP encerrado: {e}");
        }
    });

    Ok(BootstrappedServer {
        state: app_state,
        port: chosen_port,
        _mdns: mdns,
    })
}

pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "futplacar=info,futplacar_lib=info".into()),
        )
        .init();

    let headless = std::env::args().any(|a| a == "--headless");
    let data_dir = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("data");

    if headless {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async move {
            let _boot = start_backend(data_dir)
                .await
                .expect("Failed starting FutPlacar backend");
            info!("Modo --headless ativo. Pressione Ctrl+C para sair.");
            let _ = tokio::signal::ctrl_c().await;
        });
        return;
    }

    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let boot = rt
        .block_on(start_backend(data_dir))
        .expect("Failed starting FutPlacar backend");
    let port = boot.port;
    let url = format!("http://127.0.0.1:{port}/control");

    tauri::Builder::default()
        .setup(move |app| {
            let parsed = tauri::Url::parse(&url).expect("valid local url");
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(parsed))
                .title("FutPlacar — Painel de Transmissão")
                .inner_size(1280.0, 840.0)
                .min_inner_size(900.0, 620.0)
                .decorations(false)
                .maximizable(false)
                .resizable(true)
                .shadow(true)
                .background_color(tauri::window::Color(30, 35, 46, 255))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running FutPlacar Tauri application");

    // Keep runtime & mDNS alive for the lifetime of the app
    drop(boot);
    drop(rt);
}
