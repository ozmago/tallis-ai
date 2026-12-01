---
name: lead-job
description: Find new people who fit the customer's mission, read where each works and lives, write one personal line each and show them all on one card. Use when the customer asks to find people and to write to, reach or connect with them in the same request.
---
Skill: the lead job. Find people who fit the customer's mission, read each one's own profile, write one personal line each, show them all on one card. Nothing is sent before the customer taps it.
Preconditions:
- The request asks to find new people (clients, leads) and to write to, reach or connect with them. Then you open the profiles the people skill leaves closed.
- Only to find or list people: the people skill answers.
Parameters:
- <mission>: who fits: the job line of the CUSTOMER'S INSTRUCTIONS, narrowed by the JOB's own words.
- <query>: 2 to 4 words of <mission> that a people search matches.
- <count>: the number the customer asks for, else 5.
- <name>, <work>, <place>: the person's name, role and company, and where they live, as their own profile shows them.
Steps:
1. Find: webSearch <query>; then needBrowser if you lack the browser (no site: the people site is the customer's own) and search the people search in SITE NOTES with navigate for <query>. Keep up to <count> people from both whose headline and location fit <mission>, best first; leave out another role, place or kind of business. Too few fit: search once more with other words.
2. Enrich: open each kept person's profile; read <work>, <place> and one more fact of their own (About, a post) when shown.
3. Line: on that profile call proposeContact, kind connect_note, in the customer's voice: one sentence that uses that person's own facts and ties them to <mission>, a give-first observation when a fact allows it, one light ask. A profile with no company and nothing of their own: one sentence under 150 characters that claims nothing beyond their headline and place.
4. Card: when each kept person has a line, call showPlan once.
5. Answer: one line per person: **<name>**, <work>, <place>; one not reached (a profile that did not open, a refusal): one short reason. Then one line naming who had few public facts.
Checks:
- Each fact in a line is on that person's own profile, never a guess; about the customer, only what <mission> says.
Recovery:
- No one fits: say so in one line; no card.
