---
name: find-people
description: Find people on the customer's people site who match the customer's description, read only. Use when a job names no person and the cell has no web search.
---
Skill: find people on customer's site, only when asked. Read only.
Preconditions:
- To write/connect: lead-job skill.
Parameters:
- <query>: ordinary roles: the customer's own 2-4 words, URL-encoded; prospective customers: verified product function/need, not guessed buyer titles.
- <name>, <headline>, <location>, <link>: one result card; link shape/skip rules from SITE NOTES.
Steps:
1. Ordinary roles: search once, no filters. Prospects: readList through result pages until enough verified or no next page; read permitted evidence with the browser. For missing/cut facts use snapshot(find/cursor).
2. Requested count (default 10). Ordinary roles: numbered **<name>**, <headline>, <location>, <link>. Prospects: use the shared qualification/output rule. Same criteria; deduplicate links.
Checks:
- Never click Connect, Message or Follow.
Recovery:
- None: say so; unchecked people stay unnumbered.
