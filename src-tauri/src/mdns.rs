use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::collections::HashMap;
use tracing::{info, warn};

pub struct MdnsHandle {
    _daemon: Option<ServiceDaemon>,
    pub active: bool,
}

impl MdnsHandle {
    pub fn start(port: u16, local_ip: &str) -> Self {
        let daemon = match ServiceDaemon::new() {
            Ok(d) => d,
            Err(e) => {
                warn!("mDNS daemon unavailable: {e}");
                return Self {
                    _daemon: None,
                    active: false,
                };
            }
        };

        let service_type = "_http._tcp.local.";
        let instance_name = "FutPlacar";
        let host_name = "futplacar.local.";
        let mut props = HashMap::new();
        props.insert("path".to_string(), "/control".to_string());

        match ServiceInfo::new(
            service_type,
            instance_name,
            host_name,
            local_ip,
            port,
            props,
        ) {
            Ok(info_svc) => match daemon.register(info_svc) {
                Ok(_) => {
                    info!("mDNS active: http://futplacar.local:{port} -> {local_ip}");
                    Self {
                        _daemon: Some(daemon),
                        active: true,
                    }
                }
                Err(e) => {
                    warn!("mDNS register error: {e}");
                    Self {
                        _daemon: None,
                        active: false,
                    }
                }
            },
            Err(e) => {
                warn!("mDNS ServiceInfo error: {e}");
                Self {
                    _daemon: None,
                    active: false,
                }
            }
        }
    }
}
