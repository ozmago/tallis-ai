import { sourceRowForLookup,unavailableLookupRow } from "./saved-person-lookup.ts";
// Pure saved-list lineage and numbered resolution, shared by customer admission and the runner.
import type { RunRecord } from './runner.ts';
import type { ChatTurn } from './chat-history.ts';
import { savedListTargets, type PersonRead } from './plan.ts';
import { outwardSavedListRequest, numberedListSelection } from './request-scope.ts';
import { sameReadTarget } from './read-authority.ts';
import { profileCardName } from '@tallis/browser';
import { savedListInvitationRequest } from '../../broker/src/job-authority.ts';
import { REVIEW_ONLY_LINE } from './review-only.ts';
export const SAVED_LIST_READ_TOOLS = new Set(["webSearch", "webFetch", "lookAtPage", "readList", "siteRead", "accountRead", "appTools", "shopCart", "listFiles", "readFile", "searchChat", "searchBrain", "searchOldChats", "listTables", "readTable"]);
export interface SelectionContext {
  profileUrl?: (raw: string) => string | null;
  samePlanName: (a: string | undefined, b: string) => boolean;
  samePersonResource: (a: string, b: string) => boolean;
  planPersonKey: (raw: string) => string | undefined;
  wholeSavedListRequest: (rec: RunRecord) => boolean;
  requestedBoundPeople: (rec: RunRecord) => {name: string; target?: string}[];
  savedListBindings: (rec: RunRecord) => PersonRead[];
}
export function sourceForChatTurn(rec: RunRecord, turn: ChatTurn, records: readonly RunRecord[]): RunRecord | undefined {
  const sourceReply = turn.sourceReply ?? turn.reply;
  // Exact same-chat terminal provenance only. Other jobs/chats supply no person proof.
  const matches = rec.chatScope && turn.repliedAt ? records.filter(record => record.status === 'terminal' && record.result
    && record.chatScope?.agentId === rec.chatScope!.agentId
    && (record.chatScope?.chatId ?? 'c1') === (rec.chatScope!.chatId ?? 'c1')
    && (record.ownWords ?? record.job.text) === turn.customer
    && record.result.summary === sourceReply
    && Date.parse(record.startedAt) >= Date.parse(turn.at)
    && Date.parse(record.result.endedAt) <= Date.parse(turn.repliedAt!)) : [];
  return matches.length === 1 ? matches[0] : undefined;
}
// bug-legacy-chat-lineage (b19, integrator 2026-11-07): this chat's last turn was itself a saved-list action whose run
// record came from a build that wrote no list lineage (no chat scope, or no contactListSourceRunId and no contactList),
// so the customer's earlier choice of people cannot be proven and every profile read would be refused. The run then
// says so in one line before any model work; authority is never widened for such a record.
export const LEGACY_CHAT_LINE = "This chat's earlier steps come from an older version of Tallis, so I can't tell which people you chose here. Start a new task and ask for the list again; then I can do this.";
export function legacyChatTurn(rec: RunRecord, turns: readonly ChatTurn[], records: readonly RunRecord[]): boolean {
  const last = turns.at(-1);
  if (!last?.repliedAt || !outwardSavedListRequest(last.customer) || sourceForChatTurn(rec, last, records)?.contactListSourceRunId) return false;
  const reply = last.sourceReply ?? last.reply;
  const matches = records.filter(record => record.status === 'terminal' && record.result
    && (record.ownWords ?? record.job.text) === last.customer && record.result.summary === reply
    && Date.parse(record.startedAt) >= Date.parse(last.at) && Date.parse(record.result.endedAt) <= Date.parse(last.repliedAt!));
  return matches.length === 1 && (!matches[0]!.chatScope || !matches[0]!.contactListSourceRunId && !matches[0]!.contactList?.length);
}
// b29, integrator 2026-11-08T01:24:19Z guard (b): a record is a review-only no-work turn only when it carries the runner's mark
// AND did no work of any kind: no step or tool call, no history, plan, question, list, lineage, selection, observations or reads,
// no proposal, claim or receipt, and its fixed line. Anything on it: never dropped, even if marked.
export function reviewOnlyNoWork(source: RunRecord): boolean {
  const result = source.result, usage = result?.usage;
  return source.reviewOnly === true && !!result && result.summary === REVIEW_ONLY_LINE && result.state === "done" && !result.stop && !result.error
    && source.step === 0 && Array.isArray(source.history) && source.history.length === 0
    && !!usage && usage.toolCalls === 0 && usage.outwardProposals === 0 && usage.outwardClaims === 0
    && Array.isArray(source.receiptIds) && source.receiptIds.length === 0 && Array.isArray(result.receipts) && result.receipts.length === 0
    && !source.plan && !source.question && !source.contactList?.length && !source.contactListSourceRunId && source.selectedNamedProfiles === undefined
    && !source.observedPersonReads?.length && !source.authorityObservations?.length && !source.namedProfileCandidates?.length
    && !source.refusedReadAttempts?.length && !source.continuedFrom;
}

export function resolveSavedListSelection(input: RunRecord, history: readonly ChatTurn[], records: ReadonlyMap<string, RunRecord>, context: SelectionContext): RunRecord {
  const rec = {...input, originalPersonReferences: [...(input.originalPersonReferences ?? [])]};
  const job = rec.job;
  let turns = [...history];
    let latestPeopleList = false;
    let selectedListBindings: readonly PersonRead[] = [];
    let previousSelectedPeople: NonNullable<RunRecord['selectedNamedProfiles']> = [];
    let selectedListReply: string | undefined;
    let numberedSourceReply: string | undefined;
    if (!job.targets.some(target => target.kind === 'person' || target.kind === 'profile_url')
      && outwardSavedListRequest(rec.ownWords ?? job.text)) {
      const sourceForTurn = (turn: ChatTurn) => sourceForChatTurn(rec, turn, [...records.values()]);
      // An authenticated discarded candidate list is the customer's latest list,
      // even though none of its rows may be selected. Never silently use an older one.
      const boundary = turns.findLastIndex(turn => sourceForTurn(turn)?.unverifiedPeopleList === true);
      if (boundary >= 0) turns = turns.slice(boundary);
      // Authenticated no-work predecessors do not change the customer's choice.
      // Pre-model recall and guard refusals supply no person/read/send authority.
      turns = turns.filter(turn => {
        const source = sourceForTurn(turn), result = source?.result, report = result?.report;
        if (source?.unverifiedPeopleList === true) return true;
        // b29 (the design's trust review): a review-only run supplies no choice. Only its runner-only marker with nothing else on
        // the record (no history, plan, list, lineage, selection, observations or receipts; its fixed line) drops it, so the
        // find stays the last turn and a later "Connect with them" is exactly today's.
        if (source && reviewOnlyNoWork(source)) return false;
        if (!source || !result || !Array.isArray(source.history)) return true;
        const history = source.history;
        const recalled = source.contextRead === true && /^s0 the customer's own records, read with the request's words before any web search (?:→|->) (?:\d+ brain pages?(?:, \d+ old chats?)?|\d+ old chats?)(?:; they are shown below: a name of the request takes the meaning they give)?$/.test(history[0] ?? '');
        const attempts = source.refusedReadAttempts ?? [];
        const refusedOnly = recalled && attempts.length > 0 && history.length === attempts.length + 1
          && new Set(attempts.map(attempt => attempt.step)).size === attempts.length
          && history.slice(1).every((line, index) => {
            const match = /^s([1-9]\d*) read_refused url=(https?:\/\/\S+) (?:→|->) refused \(unrequested_account_page\): [^\r\n]+$/.exec(line);
            const attempt = attempts[index];
            return !!match && !!attempt && attempt.step === Number(match[1]) && attempt.url === match[2]
              && attempt.reason === 'unrequested_account_page' && (attempt.tool === 'navigate' || SAVED_LIST_READ_TOOLS.has(attempt.tool));
          }) && savedListTargets([result.summary]).length === 0;
        const emptyFailure = result.state === 'failed' && result.error?.code === 'model_error'
          && (history.length === 0 || recalled && history.length === 1 || refusedOnly);
        const refusedEnd = (result.state === 'done' || result.state === 'not_done') && !result.error && refusedOnly;
        return !((emptyFailure || refusedEnd) && !result.stop
          && !source.job.targets.some(target => target.kind === 'person' || target.kind === 'profile_url')
          && !source.originalProfileUrls?.length && !source.originalPersonReferences?.length && !source.plan
          && !source.contactList?.length && !source.contactListSourceRunId && source.selectedNamedProfiles === undefined
          && Array.isArray(source.receiptIds) && source.receiptIds.length === 0 && Array.isArray(result.receipts) && result.receipts.length === 0
          && !report?.done.length && !report?.unknown.length && !report?.skipped.length && !report?.questions.length
          && !result.usage.outwardProposals && !result.usage.outwardClaims
          && Object.values(result.usage?.outwardEffects ?? {}).every(count => count === 0));
      });
      const lastTurn = turns.at(-1);
      selectedListReply = lastTurn?.reply;
      const previousSelection = lastTurn && sourceForTurn(lastTurn);
      rec.contactList = [];
      for (const turn of [...turns].reverse()) {
        const source = sourceForTurn(turn);
        const sourceReply = turn.sourceReply ?? turn.reply;
        if (source && context.wholeSavedListRequest(source)) {
          if (source.contactListSourceRunId && source.contactList?.length) {
            rec.contactList = structuredClone(source.contactList);
            rec.directoryLookupRows = structuredClone(source.directoryLookupRows ?? []);
            rec.contactListSourceRunId = source.contactListSourceRunId;
            rec.contactListAccounts = { ...source.contactListAccounts };
            const original = records.get(source.contactListSourceRunId);
            numberedSourceReply = original?.result?.summary ?? sourceReply;
            const proof = original?.status === 'terminal' && original.chatScope?.agentId === rec.chatScope?.agentId
              && (original.chatScope?.chatId ?? 'c1') === (rec.chatScope?.chatId ?? 'c1') ? original : source;
            selectedListBindings = context.savedListBindings(proof);
            // A legacy action record can itself prove an exact previously observed pair
            // when its original list record is gone. An explicit empty selection stays empty.
            if (!original && source === previousSelection && source.selectedNamedProfiles === undefined) {
              previousSelectedPeople = source.contactList.flatMap(row => row.urls
                .filter(url => (source.observedPersonReads ?? []).some(read => context.samePlanName(read.name, row.name) && context.samePersonResource(read.url, url)))
                .map(url => ({ name: row.name, url })));
            }
            break;
          }
          continue;
        }
        const rows = savedListTargets([sourceReply], source?.observedPersonReads, context.profileUrl);
        if (!rows.length) continue;
        rec.contactList = rows; numberedSourceReply = sourceReply;
        if (source) {
          rec.contactListSourceRunId = source.runId; rec.contactListAccounts = { ...source.observedBrowserAccounts };
          rec.directoryLookupRows = rows.flatMap((row,index) => {
            if (!row.sourceText || context.profileUrl && row.urls.some(url=>context.profileUrl!(url))) return [];
            const number=Number(/^\s*(\d+)[.)]/.exec(row.sourceText)?.[1] ?? index+1);
            const binding=sourceRowForLookup(row,number,source.runId,[...(source.personLookupSources??[]),...(source.authorityObservations??[])]);
            return binding?[binding]:[];
          });
          latestPeopleList = turn === turns.at(-1);
          // A copied link is not a destination read. Its source-observed name/URL
          // pair can bind only a later explicit customer selection of this list.
          selectedListBindings = context.savedListBindings(source);
        }
        break;
      }
      // Pre-guard records lack selection metadata. Recover only through exact,
      // authenticated adjacent turns back to this list; an explicit empty selection stays empty.
      const seen = new Set<string>();
      for (let selection = previousSelection; selection && seen.size < 32 && !seen.has(selection.runId);) {
        seen.add(selection.runId);
        // A legacy child may omit source metadata while retaining the customer's
        // exact selected pairs. Recover only through its own approved-plan parent;
        // prose links and a matching old list alone cannot establish this choice.
        if (!selection.contactListSourceRunId && selection.continuedFrom && selection.selectedNamedProfiles?.length) {
          const parent = records.get(selection.continuedFrom);
          const cohort = (record: RunRecord) => JSON.stringify((record.contactList ?? []).flatMap(row => row.urls
            .map(url => [row.name.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim(), url])).sort());
          const accounts = Object.entries(selection.contactListAccounts ?? {});
          if (!parent || parent.status !== 'terminal' || parent.jobId !== selection.jobId
            || !parent.contactListSourceRunId || !parent.contactList?.length || cohort(parent) !== cohort(selection)
            || !selection.plan?.planId || selection.plan.answer !== 'approved' || parent.plan?.answer !== 'approved'
            || parent.plan.planId !== selection.plan.planId || !outwardSavedListRequest(parent.ownWords ?? parent.job.text)
            || !Number.isFinite(Date.parse(parent.startedAt)) || !Number.isFinite(Date.parse(selection.startedAt))
            || Date.parse(parent.startedAt) > Date.parse(selection.startedAt)
            || parent.chatScope?.agentId !== rec.chatScope?.agentId || selection.chatScope?.agentId !== rec.chatScope?.agentId
            || parent.chatScope?.chatId !== rec.chatScope?.chatId || selection.chatScope?.chatId !== rec.chatScope?.chatId
            || !accounts.length || Object.keys(parent.contactListAccounts ?? {}).length !== accounts.length
            || !accounts.every(([origin, account]) => parent.contactListAccounts?.[origin] === account)
            || !selection.selectedNamedProfiles.every(person => parent.selectedNamedProfiles?.some(prior =>
              context.samePlanName(prior.name, person.name) && context.samePersonResource(prior.url, person.url)))) break;
          // Local selection provenance only. No saved record, job target, plan
          // approval or receipt is changed; the normal observed-pair checks follow.
          selection = { ...selection, contactListSourceRunId: parent.contactListSourceRunId };
        }
        if (!rec.contactListSourceRunId || selection.contactListSourceRunId !== rec.contactListSourceRunId
          || !outwardSavedListRequest(selection.ownWords ?? selection.job.text)) break;
        if (selection.selectedNamedProfiles !== undefined) {
          previousSelectedPeople = selection.selectedNamedProfiles;
          break;
        }
        const turn = selection.chatHistory?.at(-1);
        const parent = turn && sourceForTurn(turn);
        if (!parent) break;
        if (parent.runId === rec.contactListSourceRunId) {
          previousSelectedPeople = (selection.contactList ?? []).flatMap(person => person.urls.map(url => ({ name: person.name, url })));
          break;
        }
        selection = parent;
      }
    }
    const requestedCount = savedListInvitationRequest(rec.ownWords ?? job.text)?.count;
    if (!job.followUpOf && !job.targets.some(target => target.kind === 'person' || target.kind === 'profile_url')
      && requestedCount !== undefined && requestedCount !== rec.contactList?.length) {
      // A quantity names this exact displayed cohort, never a larger or smaller
      // old list. Reuse the existing pre-model clarification marker, not a subset.
      rec.contactList = []; rec.selectedNamedProfiles = []; rec.originalProfileUrls = [];
      rec.originalPersonReferences = []; rec.numberedListRows = [];
      delete rec.contactListSourceRunId; delete rec.contactListAccounts;
      return rec;
    }
    // Resolve displayed row labels before deriving ANY recipient authority. A number
    // is not permission to inspect every person while the model figures it out.
    const displayedOrdinals = [...(numberedSourceReply ?? '').matchAll(/^[ \t]*(\d{1,2})[.)][ \t]+/gm)].map(match=>Number(match[1]));
    const displayed = (numberedSourceReply ?? '').split('\n').flatMap(line => {
      const ordinal = /^[ \t]*(\d{1,2})[.)][ \t]+/.exec(line);
      if (!ordinal) return [];
      const person = savedListTargets([line])[0];
      const row = person && rec.contactList?.find(row => context.samePlanName(row.name, person.name)
        && (row.urls[0] && person.urls[0] && context.samePersonResource(row.urls[0], person.urls[0])
          || row.sourceText===line && !!rec.contactListSourceRunId && !row.urls.some(url=>context.profileUrl?.(url))));
      return row ? [{number:Number(ordinal[1]),name:row.name,row}] : [];
    });
    const lookupFor = (person:typeof displayed[number]) => rec.directoryLookupRows?.find(binding=>binding.number===person.number&&context.samePlanName(binding.name,person.name));
    const unavailableFor=(person:typeof displayed[number])=>!lookupFor(person)&&!person.row.urls.some(url=>context.profileUrl?.(url))
      ? unavailableLookupRow(person.row,person.number,rec.contactListSourceRunId??'') : null;
    const numbered = !job.followUpOf ? numberedListSelection(rec.ownWords ?? job.text, displayed) : null;
    if (numbered !== null) {
      rec.numberedListRows = [];
      const chosen = numbered.kind === 'selected' ? displayed.filter(row => numbered.numbers.includes(row.number)) : [];
      const proven = chosen.length > 0 && !!rec.contactListSourceRunId
        && new Set(displayedOrdinals).size === displayedOrdinals.length
        // Markdown numbers subsequent items sequentially. Gapped raw labels may
        // name a number the screen never showed; clarify rather than guess.
        && displayedOrdinals.every((number, index) => index === 0 || number === displayedOrdinals[index - 1]! + 1)
        && new Set(chosen.map(person => lookupFor(person)?.id ?? unavailableFor(person)?.id ?? context.planPersonKey(person.row.urls[0]!))).size === chosen.length
        && chosen.every(person => lookupFor(person) || unavailableFor(person) || selectedListBindings.some(read => context.samePlanName(read.name, person.name)
          && context.samePersonResource(read.url, person.row.urls[0]!)));
      // The same proof a selection needs, for every displayed row: then "1 to N" is exactly what the screen showed.
      // Checked before the lookup rows are narrowed (Codex: else lookup-proven rows lose their proof).
      const shown = !proven && !!rec.contactListSourceRunId && displayed.length > 0 && displayed.length === displayedOrdinals.length
        && displayedOrdinals.every((number, index) => number === index + 1)
        && new Set(displayed.map(person => lookupFor(person)?.id ?? unavailableFor(person)?.id ?? context.planPersonKey(person.row.urls[0]!))).size === displayed.length
        && displayed.every(person => lookupFor(person) || unavailableFor(person) || selectedListBindings.some(read => context.samePlanName(read.name, person.name)
          && context.samePersonResource(read.url, person.row.urls[0]!)));
      rec.directoryLookupRows = proven ? chosen.flatMap(person=>lookupFor(person)?[lookupFor(person)!]:[]) : [];
      rec.contactList = proven ? chosen.map(person => lookupFor(person)||unavailableFor(person) ? person.row : ({name:person.name,urls:[person.row.urls[0]!]})) : [];
      if (proven) rec.numberedListRows = chosen.map(person => person.number);
      else if (shown) rec.numberedListShown = displayed.length;
      rec.originalProfileUrls = rec.contactList.flatMap(person => person.sourceText ? [] : person.urls);
      rec.selectedNamedProfiles = rec.contactList.flatMap(person => person.sourceText ? [] : person.urls.map(url => ({name:person.name,url})));
      rec.originalPersonReferences = rec.contactList.map(person => ({name:person.name,facts:[]}));
      previousSelectedPeople = [];
    }
    // A current customer can select a verified people list. Merely finding an old list
    // for an unrelated "them" does not grant authority to any of its profile URLs.
    if (rec.numberedListRows === undefined && !job.followUpOf && (latestPeopleList || /\b(?:these people|those people|everyone)\b/i.test(rec.ownWords ?? job.text))) {
      const personName = (name: string) => name.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
      const selected = context.requestedBoundPeople(rec).flatMap(person => person.target
        && selectedListBindings.some(read => personName(read.name) === personName(person.name)
          && sameReadTarget(read.url, person.target!)) ? [person.target] : []);
      rec.originalProfileUrls = [...new Set([...(rec.originalProfileUrls ?? []), ...selected])];
    }
    if (rec.numberedListRows === undefined && !job.followUpOf && outwardSavedListRequest(rec.ownWords ?? job.text)
      && selectedListReply && savedListTargets([selectedListReply]).length) {
      rec.selectedNamedProfiles = (rec.contactList ?? []).flatMap(person => person.urls.filter(url => !rec.contactListSourceRunId || selectedListBindings.some(read => context.samePlanName(read.name, person.name) && context.samePersonResource(read.url, url))).map(url => ({ name: person.name, url })));
      rec.originalPersonReferences.push(...(rec.contactList ?? []).map(person => ({ name: person.name, facts: [] })));
    }
    // A terminal action report may follow the selected list. Repeating that exact
    // same-chat choice retains its original observed pairs, never arbitrary old membership.
    if (!job.followUpOf && outwardSavedListRequest(rec.ownWords ?? job.text)
      && previousSelectedPeople.length) {
      const selected = previousSelectedPeople.filter(person =>
        rec.contactList?.some(row => context.samePlanName(row.name, person.name) && row.urls.some(url => sameReadTarget(url, person.url)))
        && selectedListBindings.some(read => context.samePlanName(read.name, person.name) && sameReadTarget(read.url, person.url)));
      rec.originalProfileUrls = [...new Set([...(rec.originalProfileUrls ?? []), ...selected.map(person => person.url)])];
      rec.selectedNamedProfiles = [...new Map([...(rec.selectedNamedProfiles ?? []), ...selected].map(person => [person.url, person])).values()];
      rec.originalPersonReferences.push(...selected.filter(person => !rec.originalPersonReferences!.some(ref => context.samePlanName(ref.name, person.name)))
        .map(person => ({ name: person.name, facts: [] })));
    }
  return rec;
}
export function parsedObservedProfileLabel(label: string, candidate?: { sourceLabel?: string; sourceText?: string }): ReturnType<typeof profileCardName> {
    const full = candidate?.sourceLabel;
    const display = full?.replace(/\s+/g, " ").trim();
    const proven = full !== undefined && (full === label
      || display !== undefined && display.length > 200 && `${display.slice(0, 199)}…` === label);
    return profileCardName(proven ? full : label, proven ? candidate?.sourceText : undefined);
  }
export function savedListBindings(source: RunRecord, context: Pick<SelectionContext, "samePlanName" | "samePersonResource">): PersonRead[] {
    return [...(source.observedPersonReads ?? []),
      ...(source.authorityObservations ?? []).filter(page => page.key.startsWith("browser"))
        .flatMap(page => page.links.map(link => {
          const observedCandidate = source.namedProfileCandidates?.find(person => context.samePersonResource(person.url, link.href));
          const parsed = parsedObservedProfileLabel(link.name, observedCandidate);
          const candidate = parsed && observedCandidate && context.samePlanName(observedCandidate.name, parsed.name) ? observedCandidate : undefined;
          // A raw label is still retained as evidence. Its clean alias is usable only
          // with the source browser's independently extracted candidate at this URL.
          return { name: candidate ? parsed!.name : link.name, url: link.href };
        }))];
  }
