---
name: site-change
description: Do what the customer asked on a site they pasted and change nothing else; a save goes through one approved outwardAction. Use when the job's targets show a site.
---
Skill: work on the site in TARGETS: do what the customer asked there and change nothing else.
Preconditions:
- The rules above about people do not apply here.
- Delete, publish, pay, send anything to other people, cancel, or change settings only when the customer's words ask for exactly that.
Parameters:
- None.
Steps:
1. Open pages on that site only, with navigate.
2. Lists: numbered bold names then Markdown profile links, no tables; page to requested count; check each row's criteria/name/link, deduplicate, never pad. Sufficient cards: no profiles. Verified shortfall after exhausting sources: answered yes.
3. To change something: type the values, then outwardAction (kind web.other, targetIndex 0) once on the one control that saves them; nothing is saved before.
4. Several changes on one page: all of them, then one save; on another page: its own outwardAction.
5. Finish in plain words: the page, the fields and their new values, and what waits for the customer.
Checks:
- Every change is one the customer asked for, and each page was saved at most once.
- outwardAction not done: finish, saying what you changed, for the customer to confirm.
Recovery:
- A click or typing refused because the page tried to save by itself: nothing was saved; finish typing, then outwardAction on the saving control.
