// Deployment configuration only. An invalid switch must never fall back to another executor.
export function runtimeOf(config) {
  if (config.runtime === undefined) return "tallis";
  if (config.runtime === "tallis" || config.runtime === "openclaw") return config.runtime;
  throw new Error("runtime must be tallis or openclaw");
}
export const OPENCLAW_GATEWAY_TOKEN_PATH = "/run/tallis-openclaw-server/gateway.token";
export const tallisAgentProcessOn = config => runtimeOf(config) === "tallis" && Array.isArray(config.flags) && config.flags.includes("agent-process");
