import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';

// A discovery/CLI result or an earlier process's banner is not startup proof.
export function assertGatewayPluginLoaded(log, pluginId, after = 0) {
  const fresh = stripVTControlCharacters(log.slice(after));
  const start = fresh.lastIndexOf('[gateway] http server listening');
  // Inspect the latest marker, even if incomplete; never fall back to an older success.
  const summary = start < 0 ? null : /^\[gateway\] http server listening \(\d+ plugins?(?:: ([^;\r\n)]*))?(?:[;,] [^\r\n)]*)?\)[ \t]*\r?\n/.exec(fresh.slice(start));
  const loaded = (summary?.[1] ?? '').split(',').map(id => id.trim());
  assert.ok(summary && loaded.includes(pluginId), `Gateway startup did not report required plugin ${pluginId}`);
}
