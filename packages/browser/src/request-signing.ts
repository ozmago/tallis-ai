// RFC 9421 / RFC 7638; directory-03 and web-bot-auth-architecture-02 wire profile.
// This is operator identity only. No tenant data, cookies, URLs or request bodies enter the key directory.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse } from 'node:path';

export const DIRECTORY_PATH = '/.well-known/http-message-signatures-directory';
export const DIRECTORY_TYPE = 'application/http-message-signatures-directory+json';
export interface SigningKey { privateKey: KeyObject; publicJwk: { kty: string; crv: string; x: string }; keyid: string }

export function assertSigningKeyPath(path: string): void {
  if (!isAbsolute(path)) throw new Error('signing key requires an absolute path outside git');
  let dir = realpathSync(dirname(path));
  for (;;) {
    if (existsSync(join(dir, '.git'))) throw new Error('signing keys must stay outside git');
    if (dir === parse(dir).root) break;
    dir = dirname(dir);
  }
}

export function generateSigningKey(path: string): void {
  assertSigningKeyPath(path);
  const { privateKey } = generateKeyPairSync('ed25519');
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export function loadSigningKey(path: string): SigningKey {
  assertSigningKeyPath(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.size > 16384) throw new Error('signing key must be a mode-600 regular file');
    const privateKey = createPrivateKey(readFileSync(fd));
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('signing key must be Ed25519');
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
    const publicJwk = { crv: 'Ed25519', kty: 'OKP', x: jwk.x! };
    const keyid = createHash('sha256').update(JSON.stringify(publicJwk)).digest('base64url');
    return { privateKey, publicJwk, keyid };
  } finally { closeSync(fd); }
}

export function signatureAgent(origin: string): string {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.origin !== origin.replace(/\/$/, '')) {
    throw new Error('signature agent must be an HTTPS origin');
  }
  return `"${url.origin}"`;
}

function signed(base: string, components: string, key: SigningKey, tag: string, label: string, now: number): { input: string; value: string } {
  const params = `${components};created=${now};expires=${now + 60};keyid="${key.keyid}";alg="ed25519";nonce="${randomBytes(24).toString('base64url')}";tag="${tag}"`;
  const bytes = sign(null, Buffer.from(`${base}\n"@signature-params": ${params}`), key.privateKey);
  return { input: `${label}=${params}`, value: `${label}=:${bytes.toString('base64')}:` };
}

export function requestSignature(url: string, origin: string, key: SigningKey, now = Math.floor(Date.now() / 1000)): Record<string, string> {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol)) return {};
  const agent = signatureAgent(origin);
  const headers = signed(`"@authority": ${target.host}\n"signature-agent": ${agent}`, '("@authority" "signature-agent")', key, 'web-bot-auth', 'sig1', now);
  return { 'signature-agent': agent, 'signature-input': headers.input, signature: headers.value };
}

// Generate at response time: directory signatures expire after a minute. Do not publish a static header snapshot.
export function directoryResponse(origin: string, keys: SigningKey[], now = Math.floor(Date.now() / 1000)): { body: string; headers: Record<string, string> } {
  signatureAgent(origin);
  if (!keys.length || new Set(keys.map((k) => k.keyid)).size !== keys.length) throw new Error('directory needs distinct signing keys');
  const body = JSON.stringify({ keys: keys.map((k) => k.publicJwk) });
  const digest = `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
  const signatures = keys.map((key, i) => signed(`"@authority";req: ${new URL(origin).host}\n"content-digest": ${digest}`, '("@authority";req "content-digest")', key, 'http-message-signatures-directory', `sig${i + 1}`, now));
  return { body, headers: { 'content-type': DIRECTORY_TYPE, 'content-digest': digest, 'cache-control': 'no-store',
    'signature-input': signatures.map((s) => s.input).join(', '), signature: signatures.map((s) => s.value).join(', ') } };
}

export interface RequestSigner { headers(url: string, existing: Record<string, string>): Record<string, string> }
export function optionalRequestSigner(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.warn): RequestSigner | null {
  const path = env.TALLIS_SIGNATURE_KEY_FILE;
  const origin = env.TALLIS_SIGNATURE_AGENT;
  if (!path && !origin) return null;
  try {
    if (!path || !origin) throw new Error('incomplete configuration');
    signatureAgent(origin);
    const key = loadSigningKey(path);
    log('request signing: enabled');
    return { headers(url, existing) {
      // Replace inherited signatures; a redirect must be bound to its own authority.
      const clean = Object.fromEntries(Object.entries(existing).filter(([name]) => !['signature-agent', 'signature-input', 'signature'].includes(name.toLowerCase())));
      try { return { ...clean, ...requestSignature(url, origin, key) }; }
      catch { log('request signing: unsigned request (signing failed)'); return clean; }
    } };
  } catch {
    // Never print the exception: crypto/parser errors can contain key material or paths.
    log('request signing: disabled (missing or invalid key/config); browsing unsigned');
    return null;
  }
}
