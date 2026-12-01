import { createHash } from "node:crypto";
// mcp-client lane: ConnectorAccess over the MCP client, for the cell (cell/server/connectors.mjs) and tests. The cell says
// which apps are connected now (each with its vault) and how a card is proposed; reads go straight to the app.
import { callTool, listTools, withApp, ReconnectNeeded, type VaultItem, type ConnectorApp, type ConnectorClientConfig, type ConnectorVault } from "./client.ts";
import type { ConnectorAccess } from "./tools.ts";

export interface ConnectedApp { app: ConnectorApp & { about?: string }; vault: ConnectorVault; readTools: readonly string[] }

// Freeze the grant used for this read before transport/auth can yield. Reconnecting cannot
// swap a different account into an in-flight read, nor can its refresh overwrite a newer grant.
function readVault(vault: ConnectorVault): ConnectorVault {
  const items = new Map<VaultItem, unknown>(['tokens', 'client', 'verifier', 'discovery'].map(k => [k as VaultItem, structuredClone(vault.read(k as VaultItem))]));
  let expected = JSON.stringify(items.get('tokens'));
  const unchanged = () => { if (JSON.stringify(vault.read('tokens')) !== expected) throw new ReconnectNeeded(); };
  return {
    read: key => structuredClone(items.get(key)),
    write: (key, value) => { unchanged(); vault.write(key, value); items.set(key, structuredClone(value)); if (key === 'tokens') expected = JSON.stringify(value); },
    remove: key => { unchanged(); vault.remove(key); items.set(key, null); if (key === 'tokens') expected = JSON.stringify(vault.read('tokens')); },
  };
}

export function connectorAccess(o: {
  connected: () => ConnectedApp[];
  cfg: () => ConnectorClientConfig;
  propose: ConnectorAccess["propose"];
  onCheck?: ConnectorAccess["onCheck"];
}): ConnectorAccess {
  const find = (serverId: string) => {
    const c = o.connected().find((x) => x.app.serverId === serverId);
    if (!c) throw new Error("not connected");
    return c;
  };
  return {
    identity: serverId => {
      const c = find(serverId); const tokens = c.vault.read("tokens") as { refresh_token?: string; access_token?: string } | null;
      if (!tokens?.refresh_token && !tokens?.access_token) return null;
      return createHash("sha256").update(JSON.stringify([c.app.url, tokens.refresh_token ?? tokens.access_token])).digest("hex");
    },
    connected: () => o.connected().map((c) => ({ serverId: c.app.serverId, name: c.app.name, ...(c.app.about ? { about: c.app.about } : {}) })),
    readTools: (serverId) => { try { return find(serverId).readTools; } catch { return []; } },
    tools: (serverId) => { const c = find(serverId); return withApp({ ...c.app }, readVault(c.vault), o.cfg(), listTools); },
    call: (serverId, tool, args) => { const c = find(serverId); return withApp({ ...c.app }, readVault(c.vault), o.cfg(), (client) => callTool(client, tool, args)); },
    propose: (p) => o.propose(p),
    ...(o.onCheck ? { onCheck: o.onCheck } : {}),
  };
}
