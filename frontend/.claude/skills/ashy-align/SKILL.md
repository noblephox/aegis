---
name: ashy-align
description: >-
  Bring screens built with Ashy in line with the owner's taste (VISION.md) by
  iterations: look at pictures beside an approved screen, let a fresh reviewer
  judge, fix, repeat. REQUIRED before calling any new or changed screen, card,
  form, list, dialog or layout done, in Ashy or in a project built on it. Also
  for "align this with the vision", "make it look right / prettier", "do
  several iterations of reviews", "go over the panel", or when the owner says
  they do not like how something looks.
---

# Align a screen with the vision

Lint, types and tests pass on screens the owner sends back. What they see in a
second, no check sees: cards that look alike and say little, holes, things that
do not line up, buttons nobody needs. So a screen is done when **somebody who did
not build it has looked at it beside an approved one and found nothing**, not
when the code is right.

Two sizes. **Short pass**: every time you add or change something people see.
**Full pass**: when the owner asks for iterations, or a panel was never aligned.

What decides, in this order: the owner's words in this conversation, `VISION.md`
(newer looks win), the rulebooks in `docs/`. Never your own taste.

## 1. Before you build

1. Read `VISION.md` to the end. It is the shortest file here and the one that counts.
2. Name the approved screen yours is a relative of, and open it. Yours differs
   from it only where the data does.

   | You build | Look at (public demo: `https://noblephox.github.io/ashy`) |
   |---|---|
   | a list | `/demo/items`, `/demo/executions` |
   | one thing | `/demo/items/item-001`, `/demo/policies` and one of its rows |
   | a form | `/demo/items/item-001/edit`, `/demo/items/new` |
   | an overview | `/demo` |
   | settings | `/demo/settings` |
   | rules, a log | `/demo/rules`, `/demo/activity` |

3. Say in one line what the screen is for, and what the reader does there most.
   That thing is the biggest and the first. Leave out what does not serve it.
4. **Build the small version.** No extra stats, texts, links, tabs, options or
   pages that were not asked for, search and filters over a dozen entries included.
   Offer them in a sentence instead. A logo is the real artwork or a letter tile,
   never one drawn from memory.
5. When the look is really open (a new kind of card, a new layout), do not pick
   in silence: build two or three versions from kit parts on `/studio` and give
   the owner the address. Everything else you decide yourself, from `VISION.md`.

## 2. Look

The app runs with awkward data: none, one, a full page, a hundred; long and short
names; missing values; a failed and an expired one. Perfect data hides everything.

```bash
node scripts/look.mjs /users /users/bob --url http://127.0.0.1:3100 \
  --beside /demo/items,/demo/items/item-001
```

It puts each of your screens beside the approved one, on a desktop, a tablet and a
phone, light and dark, and lists what a script can see. **Open every picture**, and
zoom in where things are small. Then the states: hover, open menu, dialog, error,
saving (`--steps`). Then use it once from start to end, as the reader would.

## 3. Judge

Not you: you know what you meant. Start **one fresh agent** that did not build it,
and give it the pictures, the address, the one line from 1.3 and this brief. (No
agents at hand? Do it yourself in a new pass, from the pictures only, and say so.)

> Review only, change nothing. The owner has a sharp eye and sends back what is
> not right at a glance. Read `VISION.md`. Open the pictures: ours is on the left,
> one they approved on the right. Then use the live page: do the reader's main job.
> Go through this list; each line has been sent back before, most more than once.
>
> **At a glance**
> - Do the cards or rows blend into each other? Can you tell one from the next
>   without reading? Is the thing you came for the strongest thing on it?
> - Is anything half empty: a wide card with one value, a hole under a short
>   card, a column that ends higher than its neighbour?
> - Does it look like the same product as the right side: same density, same
>   heights, same order, same quiet?
>
> **Line by line**
> - Everything in a row on one middle; badges, `+N`, switches and icons too.
> - Same room left and right, above and below, also inside a selected tab and
>   around a hover fill. The space from filters to table as in the approved one.
> - Controls in a row are one size, and so are their hover fills.
> - Change an option, open, tick, type, page: does anything jump or resize?
> - A press is answered at once. Nothing fades or grows late behind it.
>
> **Does it need to be there**
> - A button that does what a click on the row does, a text that repeats the
>   title, a figure shown twice, a pager over one page, a page that only repeats
>   other pages: out.
> - What happens with 100 tags, 1000 rows, a 60 letter name?
>
> **Is it true and safe**
> - Does each state say what is really so ("Enabled" on a site nobody can open
>   is not)? After an action, did what the message says really happen?
> - Can the reader lose work, a secret or their own access without a warning?
> - Plain, short words. No explanation of what the reader knows.
>
> Check each finding on the live page. Report what the owner would point at, not
> what could be argued. At most 12, worst first, each with: `serious` (misleads,
> loses, blocks, or looks broken), `medium` (they would send it back) or `small`;
> where; what one sees; the picture; the smallest cure from the kit's own parts;
> and whether the fault is the screen's or the kit's. Then a mark out of 10 and
> **ready** or **not ready**. Finding nothing is a good answer.

## 4. Fix and repeat

- Doubt first: throw out what you cannot see yourself, or what `VISION.md` settles
  the other way. Two good options: go down "Deciding an open question" there.
- Fix the cause, with kit parts. No pixel classes to push one thing into place, no
  new variant of a thing that exists. Would the owner like the old one better? Undo.
- **A fault of the kit is not patched in the screen.** In the Ashy repo use
  `ashy-fix`; elsewhere list it for Ashy (`IMPROVE.md`) and go on.
- Take the pictures again and send the reviewer back: did each cure hold, what did it
  break, what is left? From the second time on it reports only what still matters.
- Done when it says **ready** with nothing serious or medium open. Not after three
  rounds? Stop and tell the owner what keeps coming back.

## Full pass

For a whole panel, on top of the above:

1. List every page and dialog and split them into 2 to 6 scopes by what people do
   there, not by file. Large ones first. One reviewer per scope, at the same time,
   each with its own data or its own name prefix.
2. The reviewers do whole jobs: add one, change it, somebody else changes it
   meanwhile, it fails, take it away. On desktop, tablet, phone, by keyboard.
3. You collect, drop doubles and what does not hold up, and check every `serious`
   one yourself. Fixers get scopes that share no files; each works on its own copy.
4. Rounds go on until every scope is ready. A scope with nothing serious or medium
   in a round is closed; small things go on a list and do not reopen it.
5. After each round tell the owner in a few plain lines: the marks, what they would
   notice, what you decided from `VISION.md` and why, what is left. Keep one address
   up to date so they can look any time.

Commit as the project says. Merging, pushing and releasing are the owner's.

## When the owner does not like something

That is the best input there is. Do not only fix the one place.

1. Find the rule behind it. Is it in `VISION.md`? Then ask why it was missed: add the
   sign to the list in step 3, or better a check to `scripts/look.mjs` or ESLint.
2. Not there? Add it to `VISION.md` in the Ashy repo, short, marked *(picked)* with the
   date. The complaint is theirs, the cure ours.
3. Look for the same thing on every other screen and fix it there too.

## What you say at the end

The address, the pictures, which approved screen you compared with, the reviewer's
last mark and verdict, how many rounds, what is left. Without a reviewer's
**ready** say "not aligned yet", not "done".
