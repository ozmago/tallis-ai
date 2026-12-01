import { html, nothing } from "lit";
import type { ActivityItem, LoadState } from "./types";
import { loadMessage, refreshButton, relativeTime } from "./view-common";
import { t } from "./i18n.ts";

const LABEL: Record<string, Parameters<typeof t>[0]> = { queued: "activity.state.queued", running: "activity.state.running", "needs-approval": "activity.state.needsApproval", "needs-help": "activity.state.needsHelp", paused: "activity.state.paused", stopped: "activity.state.stopped", succeeded: "activity.state.succeeded", failed: "activity.state.failed", unknown: "activity.state.unknown", reconciled: "activity.state.reconciled" };
// named-agents lane: each row names the agent that ran the job (`agentName`), and "Open chat" opens that agent's chat
// (a row with no agentId is Agent 1's).
export function activityView(state: LoadState<readonly ActivityItem[]>, pending: string | null, retry: () => void, stop: (job: ActivityItem) => void, openFile: (id: string) => void, openChat: (job: ActivityItem) => void, openConnection: (id: string) => void, agentName: (agentId: string) => string | null = () => null) {
  const message = loadMessage(state, t("activity.empty"), retry);
  return html`<section class="management-view"><header class="view-header"><div><h1>${t("activity.title")}</h1></div>${refreshButton(retry)}</header>
    ${message ?? html`<div class="timeline">${state.data.map((job) => html`<article class="timeline-row state-${job.state}"><span class="timeline-dot"></span><div class="timeline-main"><div class="timeline-title"><h2>${job.title}</h2><span class="status-badge ${job.state}">${LABEL[job.state] ? t(LABEL[job.state]!) : job.state}</span></div><p>${job.latestUpdate ?? t("activity.noDetail")}</p>${job.nextStep ? html`<p class="next-step"><strong>${t("activity.next")}</strong> ${job.nextStep}</p>` : nothing}<div class="row-meta">${agentName(job.agentId ?? "a1") ? html`<span class="agent-tag" data-activity-agent>${agentName(job.agentId ?? "a1")}</span>` : nothing}<time>${relativeTime(job.updatedAt)}</time></div><div class="inline-actions">${job.conversationId || job.agentId ? html`<button class="button quiet" data-activity-open-chat @click=${() => openChat(job)}>${t("activity.openChat")}</button>` : nothing}${job.connectionId ? html`<button class="button quiet" @click=${() => openConnection(job.connectionId!)}>${t("activity.openConnection")}</button>` : nothing}${job.resultFileIds.map((id) => html`<button class="button quiet" @click=${() => openFile(id)}>${t("activity.viewResult")}</button>`)}${["queued", "running", "needs-help", "needs-approval"].includes(job.state) ? html`<button class="button danger" ?disabled=${pending === job.id} @click=${() => stop(job)}>${t("activity.stop")}</button>` : nothing}</div></div></article>`)}</div>`}
  </section>`;
}
