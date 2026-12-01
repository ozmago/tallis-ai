// The cell's mail settings (CellConfig.mail, contract 7c) and the tenant's mail credential, checked in
// one place: by cell/run-local.sh on the host before a cell starts, and by the cell when it reads its
// config. No dependencies, so the host runs it with plain node.
//
//   node cell/server/mail-config.mjs install <tenant-id> <config.json> <credential-file> <dest>
//                                            [<provision-credential-file> <provision-dest>]
//
// install checks the config (the six CellMailConfig fields and the optional provisionerUrl, each well
// formed, the prefix this tenant's own; a provisionerUrl only with a provision credential, and the
// reverse), reads the credential file through one descriptor opened without following a link
// (a regular file, private: no group or other bits, not empty), takes an AWS credentials file (ini,
// one profile) or the JSON hosts/aws-mail writes, and writes the JSON packages/mail reads
// ({accessKeyId, secretAccessKey[, sessionToken]}) to <dest>, mode 600, in one rename. It prints the
// checked config (not secret) on stdout. A refusal goes to stderr and never quotes the credential.
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export class MailConfigError extends Error {}
const refuse = (message) => { throw new MailConfigError(message); };

const FIELDS = ["customerAddresses", "region", "bucket", "pollSeconds"];
// Optional (email round 2b): the host's MailProvisioner. Absent: handle and recipient changes answer 503.
// Email self-serve (contract 7f): address may be absent until the customer chooses a handle, prefix
// may be absent (it is then inbound/<tenant id>/), and customerAddresses may be empty; an absent address or no
// customer address needs provisionerUrl (only the provisioner gives the address, the recipients, the credentials).
const OPTIONAL = ["provisionerUrl", "address", "prefix"];
const PROVISION_TOKEN = /^[A-Za-z0-9_-]{16,256}$/;

// The provisioner URL rule, the same as packages/mail checkProvisionerUrl (a test checks they agree):
// http://127.0.0.1:<port>[/] (the host's own provisioner through a one-port loopback forward) or
// https://<host>[:port][/path] with no user, query or fragment. Checked on the raw text first, so no
// URL parser quirk (a user part, a backslash, a stripped tab or newline) can widen it.
const LOOPBACK_PROVISIONER = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/;
export function checkProvisionerUrl(value) {
  const bad = () => refuse("mail config: provisionerUrl must be http://127.0.0.1:<port> or https://<host>");
  if (typeof value !== "string" || value.length > 2048 || !/^[\x21-\x7e]+$/.test(value)) bad();
  const loopback = LOOPBACK_PROVISIONER.exec(value);
  if (loopback) {
    if (Number(loopback[1]) > 65535) bad();
    return `http://127.0.0.1:${Number(loopback[1])}/`;
  }
  if (!value.startsWith("https://") || /[@?#\\]/.test(value)) bad();
  let url;
  try { url = new URL(value); } catch { bad(); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !url.hostname) bad();
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

// The ports the cell listens on inside (its API and live view 7200-7299, Chromium's CDP 9222, x11vnc
// 5900): a loopback provisioner's forwarded port would clash with them (review f2).
export function cellUsesPort(port) {
  return port !== null && ((port >= 7200 && port <= 7299) || port === 9222 || port === 5900);
}

// The host port a loopback provisioner URL names (the adapter forwards only that port), or null.
export function provisionerLoopbackPort(value) {
  if (value === undefined || value === null) return null;
  const match = LOOPBACK_PROVISIONER.exec(checkProvisionerUrl(value));
  return match ? Number(match[1]) : null;
}
// A plain address, as hosts/aws-mail checks it: no display name, no comments, no quoting.
const ADDRESS = /^[^\s@"<>(),;:\\[\]*?]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const PREFIX = /^(?:[A-Za-z0-9_.-]+\/)+$/;
const MAX_CUSTOMERS = 10;
const MAX_CREDENTIAL_BYTES = 16 * 1024;

// A checked CellMailConfig, or a MailConfigError naming the field. With a tenant id, the prefix must
// be that tenant's own folder (its last segment), so another tenant's config cannot be used by mistake.
export function checkMailConfig(value, tenantId = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) refuse("the mail config must be a JSON object");
  for (const key of Object.keys(value)) {
    if (!FIELDS.includes(key) && !OPTIONAL.includes(key)) refuse(`the mail config has an unknown field: ${key}`);
  }
  for (const key of FIELDS) {
    if (!Object.hasOwn(value, key)) refuse(`the mail config lacks ${key}`);
  }
  const { address, customerAddresses, region, bucket, pollSeconds } = value;
  const hasProvisioner = Object.hasOwn(value, "provisionerUrl");
  const hasAddress = Object.hasOwn(value, "address");
  if (hasAddress && (typeof address !== "string" || !ADDRESS.test(address))) refuse("mail config: address is not a plain address");
  if (!hasAddress && !hasProvisioner) refuse("mail config: an address chosen later needs provisionerUrl");
  if (!Array.isArray(customerAddresses) || customerAddresses.length > MAX_CUSTOMERS) refuse(`mail config: customerAddresses needs 0 to ${MAX_CUSTOMERS} addresses`);
  if (customerAddresses.length === 0 && !hasProvisioner) refuse(`mail config: customerAddresses needs 1 to ${MAX_CUSTOMERS} addresses without provisionerUrl`);
  // The prefix is this tenant's own folder: given, or derived from the tenant id.
  if (!Object.hasOwn(value, "prefix") && tenantId === null) refuse("mail config: prefix is needed when the tenant id is not known");
  const prefix = Object.hasOwn(value, "prefix") ? value.prefix : `inbound/${tenantId}/`;
  const seen = new Set();
  for (const customer of customerAddresses) {
    if (typeof customer !== "string" || !ADDRESS.test(customer)) refuse("mail config: a customer address is not a plain address");
    const folded = customer.toLowerCase();
    if (hasAddress && folded === address.toLowerCase()) refuse("mail config: the agent's own address cannot be a customer address");
    if (seen.has(folded)) refuse("mail config: a customer address is listed twice");
    seen.add(folded);
  }
  if (typeof region !== "string" || !REGION.test(region)) refuse("mail config: region is not an AWS region");
  if (typeof bucket !== "string" || !BUCKET.test(bucket) || bucket.includes("..")) refuse("mail config: bucket is not an S3 bucket name");
  if (typeof prefix !== "string" || !PREFIX.test(prefix) || prefix.split("/").some((part) => part === "." || part === "..")) {
    refuse('mail config: prefix must be folders ending with "/"');
  }
  if (tenantId !== null && prefix.split("/").at(-2) !== tenantId) refuse(`mail config: prefix is not tenant ${tenantId}'s own folder`);
  if (!Number.isInteger(pollSeconds) || pollSeconds < 15 || pollSeconds > 3600) refuse("mail config: pollSeconds must be whole seconds from 15 to 3600");
  if (Object.hasOwn(value, "provisionerUrl")) {
    checkProvisionerUrl(value.provisionerUrl);
    if (cellUsesPort(provisionerLoopbackPort(value.provisionerUrl))) {
      refuse("mail config: provisionerUrl names a port the cell uses itself (7200-7299, 9222, 5900)");
    }
  }
  return {
    ...(hasAddress ? { address } : {}), customerAddresses: [...customerAddresses], region, bucket, prefix, pollSeconds,
    ...(hasProvisioner ? { provisionerUrl: value.provisionerUrl } : {}),
  };
}

// The AWS access key as packages/mail reads it. Accepts an AWS credentials file with one profile
// (aws_access_key_id, aws_secret_access_key, optionally aws_session_token; other keys such as region
// are not copied) or the JSON hosts/aws-mail --apply writes. Messages never quote the file.
// In the cell (ini false) only the JSON form is accepted: it is the one packages/mail reads.
export function parseMailCredential(text, { ini = true } = {}) {
  const trimmed = text.trim();
  if (trimmed === "") refuse("the mail credential file is empty");
  let accessKeyId, secretAccessKey, sessionToken;
  if (!ini && !trimmed.startsWith("{")) refuse("the mail credential is not the JSON the cell reads");
  if (trimmed.startsWith("{")) {
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { refuse("the mail credential file is not valid JSON"); }
    ({ accessKeyId, secretAccessKey, sessionToken } = parsed ?? {});
  } else {
    const profiles = [];
    let current = null;
    for (const raw of trimmed.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
      const section = line.match(/^\[([^\]]+)\]$/);
      if (section) { current = new Map(); profiles.push(current); continue; }
      const pair = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (!pair || current === null) refuse("the mail credential file is not an AWS credentials file (one [profile] with key = value lines)");
      if (current.has(pair[1].toLowerCase())) refuse("the mail credential file repeats a key");
      current.set(pair[1].toLowerCase(), pair[2].trim());
    }
    if (profiles.length !== 1) refuse(`the mail credential file must hold exactly one profile, not ${profiles.length}`);
    accessKeyId = profiles[0].get("aws_access_key_id");
    secretAccessKey = profiles[0].get("aws_secret_access_key");
    sessionToken = profiles[0].get("aws_session_token");
  }
  if (typeof accessKeyId !== "string" || !/^[A-Z0-9]{16,128}$/.test(accessKeyId)) refuse("the mail credential has no valid access key id");
  if (typeof secretAccessKey !== "string" || !/^\S{16,256}$/.test(secretAccessKey)) refuse("the mail credential has no valid secret access key");
  if (sessionToken !== undefined && (typeof sessionToken !== "string" || !/^\S{1,4096}$/.test(sessionToken))) {
    refuse("the mail credential's session token is not valid");
  }
  return { accessKeyId, secretAccessKey, ...(sessionToken !== undefined ? { sessionToken } : {}) };
}

// Reads a private regular file through one descriptor opened without following a link, so the file
// checked is the file read (as cell/read-secret.mjs).
export function readPrivateCredential(path, what = "the mail credential file") {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    refuse(error?.code === "ENOENT" ? `${what} is missing: ${path}` : `${what} cannot be opened (${error?.code ?? "error"}): ${path}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) refuse(`${what} is not a regular file: ${path}`);
    if ((stat.mode & 0o077) !== 0) refuse(`${what} must be private (mode 600), not ${(stat.mode & 0o777).toString(8)}: ${path}`);
    if (stat.size > MAX_CREDENTIAL_BYTES) refuse(`${what} is too large: ${path}`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

// mail_provision_credential (7d, email round 2b): the random token hosts/aws-mail provision-credential
// writes; never an AWS key. Read with the same private-file checks; a refusal never quotes it.
export function readProvisionToken(path) {
  const token = readPrivateCredential(path, "the mail provision credential file").trim();
  if (token === "") refuse("the mail provision credential file is empty");
  if (!PROVISION_TOKEN.test(token)) refuse("the mail provision credential is not a provisioner token (hosts/aws-mail provision-credential writes one)");
  return token;
}

// A new private file (mode 600), then one rename, so dest is never half written.
function writePrivate(dest, text) {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  const temp = `${dest}.new`;
  rmSync(temp, { force: true });
  writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
  renameSync(temp, dest);
}

// Writes the credential JSON to dest (mode 600).
export function installMailCredential(source, dest) {
  writePrivate(dest, `${JSON.stringify(parseMailCredential(readPrivateCredential(source)))}\n`);
}

export function installProvisionCredential(source, dest) {
  writePrivate(dest, `${readProvisionToken(source)}\n`);
}

// A provisioner URL and its credential go together: one without the other is refused, so a cell never
// starts half set up (email round 2b).
export function checkProvisionPair(config, hasCredential) {
  const hasUrl = Object.hasOwn(config, "provisionerUrl");
  if (hasUrl && !hasCredential) refuse("mail config: provisionerUrl needs --mail-provision-credential (mail_provision_credential)");
  if (!hasUrl && hasCredential) refuse("--mail-provision-credential needs provisionerUrl in the mail config");
}

export function readMailConfigFile(path, tenantId = null) {
  let text;
  try { text = readFileSync(path, "utf8"); } catch (error) { refuse(`the mail config cannot be read (${error?.code ?? "error"}): ${path}`); }
  let value;
  try { value = JSON.parse(text); } catch { refuse(`the mail config is not valid JSON: ${path}`); }
  return checkMailConfig(value, tenantId);
}

//   install <tenant-id> <config.json> <credential-file> <dest> [<provision-credential-file> <provision-dest>]
//   install-vended <tenant-id> <config.json> <provision-credential-file> <provision-dest>
//                                         (email self-serve: no mail_credential; the cell's AWS credentials come
//                                          from the provisioner, so the config must name one)
//   loopback-port <checked config JSON>   (prints the loopback provisioner's port, or nothing)
function main(argv) {
  const [command] = argv;
  if (command === "install-vended") {
    const [, tenantId, configPath, provisionPath, provisionDest] = argv;
    if (argv.length !== 5 || !tenantId || !configPath || !provisionPath || !provisionDest) {
      refuse("usage: mail-config.mjs install-vended <tenant-id> <config.json> <provision-credential-file> <provision-dest>");
    }
    const config = readMailConfigFile(configPath, tenantId);
    checkProvisionPair(config, true);
    if (process.env.MAIL_ENGINE === "docker" && provisionerLoopbackPort(config.provisionerUrl) !== null) {
      refuse("mail config: under Docker the cell cannot reach the host's 127.0.0.1; use an https:// provisionerUrl");
    }
    readProvisionToken(provisionPath);
    installProvisionCredential(provisionPath, provisionDest);
    process.stdout.write(`${JSON.stringify(config)}\n`);
    return;
  }
  if (command === "loopback-port" && argv.length === 2) {
    let config;
    try { config = JSON.parse(argv[1]); } catch { refuse("loopback-port takes the checked config JSON"); }
    const port = provisionerLoopbackPort(config?.provisionerUrl);
    if (port !== null) process.stdout.write(`${port}\n`);
    return;
  }
  const [, tenantId, configPath, credentialPath, dest, provisionPath, provisionDest] = argv;
  if (command !== "install" || !tenantId || !configPath || !credentialPath || !dest || (argv.length !== 5 && argv.length !== 7)
    || (argv.length === 7 && (!provisionPath || !provisionDest))) {
    refuse("usage: mail-config.mjs install <tenant-id> <config.json> <credential-file> <dest> [<provision-credential-file> <provision-dest>]");
  }
  const config = readMailConfigFile(configPath, tenantId);
  checkProvisionPair(config, argv.length === 7);
  // Docker has no one-port loopback forward (podman's pasta -T): there only an https provisioner works.
  if (process.env.MAIL_ENGINE === "docker" && provisionerLoopbackPort(config.provisionerUrl) !== null) {
    refuse("mail config: under Docker the cell cannot reach the host's 127.0.0.1; use an https:// provisionerUrl");
  }
  // Both are checked before either is written.
  parseMailCredential(readPrivateCredential(credentialPath));
  if (provisionPath) readProvisionToken(provisionPath);
  installMailCredential(credentialPath, dest);
  if (provisionPath) installProvisionCredential(provisionPath, provisionDest);
  process.stdout.write(`${JSON.stringify(config)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`--mail: ${error instanceof MailConfigError ? error.message : "the mail config could not be checked"}\n`);
    process.exit(64);
  }
}
