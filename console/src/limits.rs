//! Deployment-level settings for capacity and long-running tasks.
pub fn positive(key: &str, default: u32) -> Result<u64, String> {
    match std::env::var(key) {
        Ok(raw) => raw
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)
            .map(u64::from)
            .ok_or_else(|| format!("{key} 需为正整数")),
        Err(std::env::VarError::NotPresent) => Ok(default.into()),
        Err(e) => Err(format!("{key}: {e}")),
    }
}
pub fn startup() -> Result<u64, String> {
    positive("PHYXI_MODEL_START_TIMEOUT_SECONDS", 3600)
}
