// Shared operator identity. This module never writes keys or reads tenant state.
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { pathToFileURL } from 'node:url';
import { DIRECTORY_PATH, directoryResponse, loadSigningKey, signatureAgent } from '../../packages/browser/src/request-signing.ts';

export function signingOptions(config: string): string[] {
  try {
    const values = new Map<string, string>();
    for (const line of config.split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const match = /^(AGENT_ORIGIN|KEY_FILE|UPSTREAM_HOST)=(.+)$/.exec(line);
      if (!match || values.has(match[1])) throw new Error('bad configuration');
      values.set(match[1], match[2]);
    }
    const origin = values.get('AGENT_ORIGIN')!, key = values.get('KEY_FILE')!;
    signatureAgent(origin);
    // Docker volume syntax cannot represent these delimiters safely.
    if (!key || /[:,\r\n]/.test(key)) throw new Error('bad path');
    loadSigningKey(key);
    return ['--volume', `${key}:/run/secrets/request_signing_key:ro`, '--env', `TALLIS_SIGNATURE_AGENT=${new URL(origin).origin}`];
  } catch { return []; }
}

export function directoryHandler(origin: string, keyPaths: string[], upstreamHost?: string): RequestListener {
  signatureAgent(origin);
  const authority = new URL(origin).host;
  if (upstreamHost && (!/^[a-z0-9.-]+(:[0-9]+)?$/.test(upstreamHost) || new URL(`https://${upstreamHost}`).host !== upstreamHost)) throw new Error('bad upstream authority');
  return (req, res) => {
    if (!req.headers.host || (req.headers.host !== authority && req.headers.host !== upstreamHost)) { res.writeHead(421).end(); return; }
    if (req.url !== DIRECTORY_PATH && req.url !== DIRECTORY_PATH + '/') { res.writeHead(404).end(); return; }
    if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return; }
    try {
      const response = directoryResponse(origin, keyPaths.map(loadSigningKey));
      res.writeHead(200, response.headers).end(response.body);
    } catch { res.writeHead(503, { 'cache-control': 'no-store' }).end(); }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, file = '/etc/tallis/request-signing.conf', port = '7992'] = process.argv.slice(2);
    let config = '';
    try { config = readFileSync(file, 'utf8'); } catch { /* optional: unsigned */ }
    const options = signingOptions(config);
    if (mode === 'options') {
      for (const option of options) process.stdout.write(`${option}\0`);
    } else if (mode === 'serve' && options.length && /^[0-9]+$/.test(port) && +port > 1023 && +port < 65536) {
      const key = options[1].slice(0, -':/run/secrets/request_signing_key:ro'.length);
      const origin = options[3].slice('TALLIS_SIGNATURE_AGENT='.length);
      const server = createServer(directoryHandler(origin, [key], /^UPSTREAM_HOST=(.+)$/m.exec(config)?.[1]));
      server.on('error', () => { console.error('request signing directory unavailable'); process.exitCode = 1; });
      server.listen(+port, '127.0.0.1');
    } else { throw new Error('disabled'); }
  } catch { console.error('request signing directory disabled or invalid configuration'); process.exitCode = 1; }
}
