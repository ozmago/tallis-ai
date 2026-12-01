// agent-process lane: the Runner as the cell server's host sees it when the runner lives in the agent's own process
// (agent-process.mjs). The host's eleven calls, each an async call over the channel (agent-channel.mjs); the host awaits
// every one (agent-host.mjs).
export class RemoteRunner {
  constructor(channel) { this.channel = channel; }
  start(job, limits, opts = {}) { return this.channel.call("runner.start", job, limits, opts); }
  resume(event, opts = {}) { return this.channel.call("runner.resume", event, opts); }
  canContinue(runId) { return this.channel.call("runner.canContinue", runId); }
  prepareContinuation(runId, limits) { return this.channel.call("runner.prepareContinuation", runId, limits); }
  savedCheckpoint(runId, jobId, tenantId) { return this.channel.call("runner.savedCheckpoint", runId, jobId, tenantId); }
  prepareStoppedContinuation(runId, jobId, tenantId, limits) { return this.channel.call("runner.prepareStoppedContinuation", runId, jobId, tenantId, limits); }
  runPrepared(runId, limits) { return this.channel.call("runner.runPrepared", runId, limits); }
  restart(runId) { return this.channel.call("runner.restart", runId); }
  recover() { return this.channel.call("runner.recover"); }
  endWait(continuationId, how) { return this.channel.call("runner.endWait", continuationId, how); }
  answer(runId, text) { return this.channel.call("runner.answer", runId, text); }
  privateAnswer(runId, askId, answer) { return this.channel.call("runner.privateAnswer", runId, askId, answer); }
  lateAnswer(runId) { return this.channel.call("runner.lateAnswer", runId); }
  waitingAnswer(runId) { return this.channel.call("runner.waitingAnswer", runId); }
  requestPause(runId, pauseId) { return this.channel.call("runner.requestPause", runId, pauseId); }
  requestStop(runId) { return this.channel.call("runner.requestStop", runId); }
  stopBeforeOutward(runId) { return this.channel.call("runner.stopBeforeOutward", runId); }
}
