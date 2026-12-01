import { deferredBrowser, prepareRecheck } from './deferred-browser.mjs';
// agent-process lane (backlog ch-agent-process): the agent loop in its own process, as its own OS user (tallis-agent in
// the image, supervisord program agent-process). It holds the agent's broker credential (the broker's /agent routes
// only) and the key proxy's token, never the customer's approval key: the cell server keeps that, with the customer's
// routes and the run queue (CellAgentHost). Here: the Runner, its model clients, its browser tools and the tabs they
// drive (agent-tabs.mjs), the web and public reads. What a run reaches of the cell it asks over the channel
// (agent-services.mjs); the cell server drives the runner over the same channel (remote-runner.mjs).
//
// One cell server at a time. When it goes, this process ends too (supervisord starts it again), and when this process
// goes, the cell server ends (openCellAgentHost onAgentLost): both start again the way a cell starts, so a run cut off
// in the middle is handled as a restart handles it today (recover; an attempt whose outcome is unknown is never retried).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { listenChannel } from "./agent-channel.mjs";
import { AGENT_SOCKET, remoteServices } from "./agent-services.mjs";

export { AGENT_SOCKET };
import { cellOpenTools, cellRunnerDeps, siteSendLock } from "./agent-runner.mjs";
import { AgentTabs, attachAgentBrowser } from "./agent-tabs.mjs";
import {
  BROKER_SOCKET, DEFAULT_ALLOWED_ORIGINS, brokerUnavailable, cellCatalog, cellIsPublic, cellModels, cellPublicRead, cellWebTools,
  profilesDir, secretRef, tenantModelKey,
} from "./agent-host.mjs";
import { DOWNLOADS_DIR } from "./downloads.mjs";
import { tallisAgentProcessOn } from "./runtime.mjs";
import { keyProxyOf, waitForToken } from "./key-proxy.mjs";
import { modelRoute } from "./model-choice.mjs";
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";
import { testLoginBroker } from "./test-login-jobs.mjs";

// The broker may still be starting: its agent client, tried again while the socket is missing or refusing.
async function connectAgent({ socketPath, credential, waitMs = 30_000, retryMs = 200, brokerPackage }) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { return await brokerPackage.connectAgentBroker({ socketPath, credential }); } catch (error) {
      if (!brokerUnavailable(error) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}

export async function startAgentProcess({
  config, tenantId, stateRoot = "/data", secretsDir = "/run/secrets", socketPath = AGENT_SOCKET, brokerSocket = BROKER_SOCKET,
  keyProxy = null, onCellGone = () => process.exit(0), log = (line) => process.stderr.write(`${line}\n`),
}) {
  const [agentPackage, browserPackage, brokerPackage] = await Promise.all([
    import("../../packages/agent/src/index.ts"),
    import("../../packages/browser/src/index.ts"),
    import("../../packages/broker/src/index.ts"),
  ]);
  const { Runner, jevProgressCheck } = agentPackage;
  const fixture = config.testFixture === true;
  const allowedOrigins = config.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const fixtureSites = fixture && Array.isArray(config.fixtureSites) ? config.fixtureSites : [];
  const { isBlockedHostnameOrIp, resolvePinnedHostname } = await import("../../packages/agent/src/web/openclaw/ssrf.ts");
  const resolvesPublic = async (hostname) => { try { await resolvePinnedHostname(hostname); return true; } catch { return false; } };
  const catalog = cellCatalog(config, agentPackage);
  const generations = config.secretGenerations;

  const agentBroker = await connectAgent({ socketPath: brokerSocket, credential: secretRef("broker_agent_credential", tenantId, secretsDir, generations), brokerPackage });
  const downloadsDir = config.downloadsDir === null ? null : typeof config.downloadsDir === "string" ? config.downloadsDir : DOWNLOADS_DIR;
  // Listen for the cell even when Chromium is hung; browser calls connect on demand.
  const base = deferredBrowser(() => attachAgentBrowser(Number(config.cdpPort ?? 9222), { downloadsDir }));

  let cell = null;           // the cell's calls (remoteServices) once it said hello
  let runner = null;
  let helloed = false;
  let channel = null;
  let tabs = null;
  const build = (hello) => {
    const { services, agent } = remoteServices(channel, hello);
    // The customer's own model key (kept by the cell, read at each call), else the cell's through the key proxy.
    const cellKey = keyProxy ? keyProxy.token : tenantModelKey(join(secretsDir, "model_credential"));
    const own = { read: () => (agent.ownModelKey ? agent.ownModelKey() : null) };
    const route = modelRoute(own, cellKey, { baseUrl: config.modelBaseUrl, ...(keyProxy ? { via: keyProxy.model } : {}) });
    const { model, researchModel, split, pickedClient } = cellModels({ config, agentPackage, catalog, route });
    const web = cellWebTools(secretsDir, allowedOrigins, agentPackage, async (path, type) => (agent.extract ? agent.extract(readFileSync(path), type) : { text: null, reason: "no reader" }));
    // The rented address's policy and allowance stay the cell's; each answer is asked at the moment the browser needs it.
    const rentedAddress = agent.rentedAllow ? {
      policyFor: (jobId, runId) => ({
        allow: (site) => agent.rentedAllow(jobId, runId, site),
        count: (site, bytes) => agent.rentedCount(jobId, runId, site, bytes),
        room: () => agent.rentedRoom(),
        claim: (site) => agent.rentedClaim(jobId, runId, site),
      }),
      note: (runId, event) => agent.rentedNote(runId, event),
    } : null;
    const publicReads = browserPackage.publicReader({ browser: async () => { await base.ensure(); return base.browser; }, isPublic: cellIsPublic({ isBlockedHostnameOrIp, resolvesPublic, fixtureSites }) });
    const riskRef = secretRef("risk_credential", tenantId, secretsDir, generations);
    const local = {
      broker: testLoginBroker(agentBroker, (jobId) => (agent.testLogin ? agent.testLogin(jobId) === true : false)),
      model,
      researchModel,
      split,
      web,
      ...(web ? { publicRead: cellPublicRead({ reader: publicReads, rentedAddress }),
        lookPage: ({ url, part, refuseHost, refuseUrl }) => publicReads.look({ url, part, ...(typeof refuseHost === "function" ? { refuseHost } : {}), ...(typeof refuseUrl === "function" ? { refuseUrl } : {}) }) } : {}),
      apps: new agentPackage.ConnectorTools(services.connectors ?? { connected: () => [], tools: async () => [], readTools: () => [], call: async () => ({ ok: false }), propose: async () => ({ refused: "no apps" }) }),
      pickedClient,
      catalog,
      progressCheck: fixture ? null : keyProxy
        ? jevProgressCheck({ credential: { ...riskRef, path: keyProxy.tokenPath }, endpoint: `${keyProxy.risk}/decisions` })
        : jevProgressCheck({ credential: riskRef }),
      openTools: cellOpenTools({ browserPackage, stateRoot, allowedOrigins, isBlockedHostnameOrIp, resolvesPublic, resolvePinnedHostname,
        uploads: agent.uploadCheck ? { check: agent.uploadCheck, read: agent.uploadRead } : null,
        rentedAddress, browser: () => base.browser, fixture, rentedBypass: config.rentedBypass,
        neverSites: allowedOrigins.map((origin) => siteKeyOf(origin)).filter(Boolean),
        tabForJob: async (jobId) => tabs.session(await agent.tabForJob(jobId)),
        sendLock: siteSendLock() }),
    };
    cell = { services, agent };
    runner = new Runner(cellRunnerDeps({ stateRoot, configTimeZone: config.timeZone, services, local }));
  };

  const theRunner = () => {
    if (!runner) throw new Error("the cell server has not said hello");
    return runner;
  };
  const handlers = {
    // The cell server's first call: the names it answers. The runner is built on them, once.
    "agent.hello": (hello) => {
      if (helloed) throw new Error("this agent process already serves a cell server");
      build(hello);
      helloed = true;
      return { ok: true, pid: process.pid };
    },
    "runner.start": (job, limits, opts) => theRunner().start(job, limits, opts ?? {}),
    "runner.resume": (event, opts) => theRunner().resume(event, opts ?? {}),
    "runner.canContinue": (runId) => theRunner().canContinue(runId),
    "runner.prepareContinuation": (runId, limits) => theRunner().prepareContinuation(runId, limits),
    "runner.savedCheckpoint": (runId, jobId, tenantId) => theRunner().savedCheckpoint(runId, jobId, tenantId),
    "runner.prepareStoppedContinuation": (runId, jobId, tenantId, limits) => theRunner().prepareStoppedContinuation(runId, jobId, tenantId, limits),
    "runner.runPrepared": (runId, limits) => theRunner().runPrepared(runId, limits),
    "runner.restart": (runId) => theRunner().restart(runId),
    "runner.recover": () => theRunner().recover(),
    "runner.endWait": (continuationId, how) => theRunner().endWait(continuationId, how),
    "runner.answer": (runId, text) => theRunner().answer(runId, text),
    "runner.privateAnswer": (runId, askId, answer) => theRunner().privateAnswer(runId, askId, answer),
    "runner.lateAnswer": (runId) => theRunner().lateAnswer(runId),
    "runner.waitingAnswer": (runId) => theRunner().waitingAnswer(runId),
    "runner.requestPause": (runId, pauseId) => theRunner().requestPause(runId, pauseId),
    "runner.requestStop": (runId) => theRunner().requestStop(runId),
    "runner.stopBeforeOutward": (runId) => theRunner().stopBeforeOutward(runId),
    // Lane recheck: one look again in a fresh agent tab, read only (the gate's recheck mode).
    "recheck.look": async (plan) => {
      await prepareRecheck(base);
      return browserPackage.lookAgain({ page: base.page, plan, broker: agentBroker, stateRoot, allowedOrigins, ownsContext: true,
        blockedHost: isBlockedHostnameOrIp, resolvesPublic });
    },
  };
  tabs = new AgentTabs({
    base,
    // profiles-addon: in every cell; the cell server allows an agent its own profile (the flag or the plan).
    profilesDir: profilesDir(stateRoot),
    onMoved: (handle, targetId) => { if (cell?.agent.tabMoved) cell.agent.tabMoved(handle, targetId); },
  });
  Object.assign(handlers, tabs.handlers());
  // Listening only now, with every handler in place.
  channel = await listenChannel({
    socketPath,
    handlers,
    log,
    // One cell server per life of this process: when it goes after its hello, this process goes too.
    onDisconnect: () => { if (helloed) onCellGone(); },
  });
  return { channel, tabs, close: async () => { await channel.close(); await base.close().catch(() => {}); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o007);
  const config = JSON.parse(readFileSync(process.env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json", "utf8"));
  // Off for a cell without the flag: the runner stays in the cell server, and this exits 0 (supervisord leaves it).
  if (!tallisAgentProcessOn(config)) {
    process.stdout.write("agent process: off for this cell (no agent-process flag)\n");
    process.exit(0);
  }
  const keyProxy = keyProxyOf();
  (async () => {
    if (keyProxy) await waitForToken(keyProxy);
    const started = await startAgentProcess({
      config,
      tenantId: process.env.TALLIS_TENANT_ID ?? "",
      stateRoot: process.env.TALLIS_CELL_DATA ?? "/data",
      secretsDir: process.env.TALLIS_CELL_SECRETS ?? "/run/secrets",
      socketPath: process.env.TALLIS_AGENT_SOCKET ?? AGENT_SOCKET,
      brokerSocket: process.env.TALLIS_BROKER_SOCKET ?? BROKER_SOCKET,
      keyProxy,
      // The cell server went: 75, so supervisord starts this again for the next one.
      onCellGone: () => process.exit(75),
    });
    process.stdout.write(`agent process listening on ${process.env.TALLIS_AGENT_SOCKET ?? AGENT_SOCKET}\n`);
    const stop = () => { void started.close().finally(() => process.exit(0)); };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  })().catch((error) => {
    process.stderr.write(`agent process: ${error.message}\n`);
    process.exit(1);
  });
}
