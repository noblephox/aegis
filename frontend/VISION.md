# Vision

Where Ashy is going, read back from its own history: 92 commits, the changelog, the retired
planning notes (`TODO.md`, `ISSUES.md`, `COMPARE.md`, `RESEARCH.md`, still in git before `0a7d0a2`)
and the restyle merged on 2026-12-22. **It decides what the rulebooks leave open.** The rulebooks
(`docs/DESIGN_GUIDELINES.md`, `docs/COLOR.md`) say how things are; this says which way to lean.

Lines marked *(picked)* are choices the owner made and that were written down at the time. The
rest is inferred from what was changed, kept or undone, and is weaker: when the owner says
otherwise, this file is what changes.

## In one paragraph

Ashy is a tool for people who look at it all day. It is dense, calm and neutral; it stays still;
colour appears when something is wrong; and one thing looks and works one way everywhere. It
should feel finished to the pixel without ever drawing attention to itself. It is built so that an
agent who has never seen it still produces a good screen.

## What it is moving toward

Each of these moved the same way several times. The arrow is the direction; keep going.

1. **Louder → calmer.** Dark was reworked because it was tiring after a while *(picked)*. Accents
   were toned down, chart colour became grey, the healthy pill became quiet, tabs lost their
   raised pill, unread items lost their tint, selected rows lost their fill. The last restyle
   dimmed secondary text and hairlines again. When two options are equal, the quieter one wins.
2. **Decoration → meaning.** Colour is for states. Charts are neutral or a status, never the
   accent. An outline says "this can be clicked". An icon, a badge or a line that says nothing goes.
3. **Many options → few good ones.** 16 themes became 12, then generated scales; three modes became
   two; intensity and seven contrast steps became three levels; two table cores became one; `Any / All`,
   `StatusDot`, `VirtualTable`, side sheets and the select-all box were removed. Removing is progress.
4. **Hand-picked → generated and checked.** Colours come from numbers and rules, not from a picker.
   A value used twice becomes a token; a rule that can be checked becomes a check.
5. **Special cases → one rule.** One surface inset, one card gap, one divider, one easing, one date
   format, one behaviour per control. An exception needs a reason a user would notice.
6. **Moving → still.** Nothing jumps: not at load, not at hydration, not in Select Mode, not when a
   value is set, not when a page changes. More work went into this than into any feature.
7. **Boxes → space.** Page and cards part by lightness, and lines inside a card are quieter than the
   card's edge. Flat, no shadows on what does not float, no second frame inside a frame.
8. **Explaining → trusting.** Subtitles, helper lines, "e.g." placeholders, hint bars and repeated
   facts were cut in nearly every round. The operator knows the job.
9. **Fixing screens → fixing the owner.** A bug is fixed once, in the file whose job it is, and guarded.

## What good looks like

- **Calm at hour eight.** No glare and no pure black. Soft steps between page, card and popup. Text you
  read is clearly stronger than text that labels it.
- **Dense, not cramped.** 32px controls, 44px rows, 14px text, 24 / 16 / 12 spacing. A sparse wide card is
  as wrong as a crowded one. No holes under short cards, no lone card on a row.
- **Lined up.** Text edges, baselines and optical centres agree to the pixel, between a card and the table
  under it as well as inside a row. Numbers are tabular.
- **One family.** The older, quieter screens are the reference; new widgets join them, not the other way
  round *(picked)*.
- **Same thing, same look.** A status, a tag, a menu, a date looks and acts the same on every screen.
- **Quick and quiet motion.** 100 to 250ms, ease-out, from where it came. No bounce, no press
  movement *(tried and removed)*, no strobing skeletons. Reduced motion is a real mode.
- **Whole on a phone.** 40px targets, 16px inputs, lists instead of squeezed tables. Desktop is where the
  work happens and comes first when the two conflict.
- **Honest states.** Loading, empty, stale, failed and forbidden are designed, and say what happened.
- **Neutral by default.** Graphite and Ash. A theme is a tint over the same design, and every rule holds for
  every hue.

## The owner's review of 2026-12-23

Fifteen looks the owner marked in the running demo *(picked)*. **It wins over any older line here or in the
rulebooks.** What is wrong is theirs; how it is cured was left to us, so a cure may be tuned, the complaint not.

1. **One roundness.** A small control looks as round as a big one: a day in the calendar, a row in a popup and
   the button under them are as round as the pill that opened them.
2. **Nothing is shifted sideways without a reason anyone sees.** Headings, notes and cards share their edges.
   The space over a table belongs to its heading and is no larger than it needs to be.
3. **Content sits in the middle of its card**, not at the top with a hole under it.
4. **A selected or open row is marked quietly**, by a neutral fill. No coloured bar.
   In the side menu hover and open share one grey; the bar and the icon tell the open page, and a mouse opens it on
   the press *(picked, 2026-12-25)*.
5. **Same height, same weight.** A filled button does not look taller or thicker than an outlined one beside it.
6. **Even padding.** What sits in a bar or a box has the same space above, below and at its sides.
7. **Two kinds of cards.** *Fixed cards* are a set number of panels on a page and stand a card gap apart. *Entry
   cards* are a table drawn as cards: the gap between them is the gap under the filters, and they have what a
   table has, a pager included. A lit card keeps its inner lines visible.
8. **Pages are fuller.** Wide cards that hold one value or one chip are a waste of the screen. Try the denser
   layout, look at it, and take it back when it is not better.
9. **Tabs and segmented switches belong to the buttons**: the rail has their height, roundness, fill and type.
10. **The three dots of a row are as strong as the row's text.**
11. **Filters stand directly over what they filter.** Figures do not come between them and the data.
12. **A panel opened inside a card does not repeat the card's own lines.** One separator does one job.
13. **One button size outside tables, and one way to close.** Never a cross at the top and a Close at the bottom.
14. **An icon does not move because the pointer is on it.** Only a state turns or spins.

And how to work: colours may be tuned where the whole gets better, inside the colour rulebook or by changing it;
every distance has a reason; labels, badges and buttons in one row agree to the pixel; the whole page is judged,
not only its parts; one set of rules on every page. **The kit is improved and the demo gets better by it, never
the demo alone.**

## The owner's second look of 2026-12-24

More marks in the running demo *(picked)*. **It wins over the review above** and over any older line.
The complaints are the owner's, the cures ours.

1. **A copy button stands right behind what it copies**, be it the title or a tag. So it comes before the badges
   on one page and after them on another; that is meant *(picked: looked at twice and kept)*.
2. **Columns end on one line.** Where cards stand in columns side by side, the last card of the shorter column
   grows to the foot of the longer one, even when nothing fills the room. What is in it stays at its top.
3. **Less round.** One roundness stays, but a smaller one: a control reads as a rectangle with soft corners,
   never as half a pill. Only badges and tags are pills.
4. **Hover is one clean step.** Text, icon, fill and edge change together, once, in the same time; nothing
   blinks, lags behind or changes twice while the pointer crosses the edge.
5. **A hover fill has even room** around what it holds, left and right alike, icon included.
6. **Hover does not touch the lines.** The separators above and below a lit row look the same as each other and
   as they did before.
   A line inside something that lights up as a whole (a card) stands off the lit fill as it does at rest
   *(fifth look)*.
7. **A control inside a bar is quieter than the bar's actions.** How many are selected is a value with a
   menu: a quiet fill, neither bare text nor an outlined action *(fifth look)*.
8. **A panel has the same room at its top as at its sides**, and a cross in its corner stands as far from the
   top as from the side, level with the heading.
9. **A switch stands right beside its label**, before it, as a checkbox does, centred on the label's line. Never
   at the far end of a card, where the eye has to guess which label it belongs to.
10. **A badge keeps its look on every ground.** On a lit or selected row it is as much lighter than the row as
    it is on a resting one; it never turns into a dark hole.
11. **Overview shows figures and charts first**, as one block, then what needs attention *(picked)*.

## The owner's third look of 2026-12-24

*(picked)* **It wins over both looks above.**

1. **A click leaves nothing behind on a row.** Neither the row whose details are open nor the one whose page is
   loading has a fill. A row lights up under the pointer, and that is all.
2. **Buttons keep their first roundness**, `10px` on `32px`: `8px` was too square.
3. **What is smaller, and what opens, follows the filter pill**: small buttons, days and the rows of a popup are
   as round for their height, and the popup's corner runs along its rows' corners. This is how "less round" is
   met now: where a popup and its rows were too round, not the buttons.

## The owner's fourth look of 2026-12-24

*(picked)* **It wins over the looks above.**

1. **In the middle of a page a stuck card is a card among cards**: the same `12px` above it, below it and to its
   neighbour. The page's own margin is for the page's top.
2. **Nothing fades into the dark.** What is out of view is cut at the edge of what holds it.
3. **Badges, titles and the marks beside them share one middle**, to half a pixel, whatever their type.
4. **Copy and reveal buttons are one size everywhere, and are lit over all of it.**
5. **A switch is a rail as strong as a button, and in it the chosen part as a stronger fill**, `2px` inside it all
   round. No outlines: with one, the chosen part looked higher than its rail.
6. **A frame lies inside what it frames**, so no ground shows between the two in the corners.
7. **A cross is a dialog's cross** wherever a panel is closed: `32px`.
8. **A filled button is a pixel smaller on every side** than the outlined ones beside it, so it looks as large; no line, no
   edge colour *(2026-12-25; before: an edge, then a hollow line)*.
9. **A lit row has even room** in a menu, a line above it included.

## What the owner sent back in panels, 2026-12-20 to 2026-12-31

Said about two products built on Ashy *(picked)*. **It wins over the looks above** and holds for every screen,
the demo's too. The complaints are the owner's, the cures ours.

1. **A card has a face.** Cards that blend into each other and stand half empty were sent back more often than
   anything else. Each shows at a glance which one it is: a logo or a coloured letter tile, then its name, then
   the thing one comes for, largest. A logo's own colours are who it is, not a state, so they may stay *(picked)*.
2. **A pager and "per page" come with the second page.** One page has neither *(picked)*.
3. **A choice does not change the shape of the page.** Two columns stay two columns and end on one line whatever is
   switched on in them. The shorter card grows, even when nothing fills it; the cards are not stretched over the
   whole width instead *(picked)*.
4. **Every list has an answer for a hundred.** Tags, badges and entries are capped or scroll inside their card, so
   one of them never makes a row or a column grow.
5. **Everything in a row of small buttons is one size, its hover fill too**, and large enough to hit. A button that
   only does what the thing beside it already does goes *(asked: "why do we need this")*.
6. **A page earns its place.** An overview that only repeats what other pages say is removed, and the few figures
   that matter move to where they are used *(picked)*. One that stays says what is wrong right after its figures.
7. **Nothing unasked.** No links, texts, options or steps on top of what was asked for: that is
   "overcomplicating". Build the small thing, offer the rest in a sentence.
8. **A press is answered in the same frame.** What fades or grows behind the pointer is felt as lag, first of all in
   the side menu: there everything changes at once *(picked)*.
9. **An order that decides something is set by drag and drop**, in the rows themselves, with one line that says what
   the order does. No priority numbers, no up and down buttons *(picked)*.
10. **A badge stands off its card at a glance.** Neutral, but never the same grey as what it lies on *(picked)*. A value
    picked in a field is text, no badge in the field *(changed by the look at surfaces below)*.
11. **A setting says what each choice does.** Two named choices ("Aegis makes them", "By hand") rather than a switch
    whose off side the reader has to work out *(picked)*.

## The owner's look at surfaces, 2026-12-31

*(picked)* **It wins over everything above.** What was wrong: things deep inside each other (a badge in a field in a
card) lost their contrast, because every level was a little lighter than the last and had an outline to make up for it.

1. **Three fills, far enough apart to be seen**: quiet, clear, strong. No fourth, and no thing with a grey of its own.
2. **A field on a card is hollow**: an outline, no fill. On the page itself (search, filters) it has a fill, darker than a button's.
3. **No badges inside fields and buttons.** The values of a field are its text.
4. **An option to tick never has a line**: a faint box while it is off, a soft fill when it is on. A bright frame shouted, a
   brighter fill was too much for so large an area: *the larger the area, the softer the fill*. A thin line only while it
   was off came and went with every tick *(tried and taken back, 2027-01-01)*.
5. **A status always has its pill**, "Enabled" too. As plain text it no longer lined up with "Disabled" and looked like
   another kind of thing *(tried and taken back)*.
6. **Fewer fills that say nothing**: a category in a table is text.
   Status is then found at once. A table keeps its lit head over darker rows *(a head without a fill was tried and taken back)*.
   The foot of a card or a dialog has a lighter band and a line: with the line alone it did not part *(tried and taken back)*.
7. **Every card title stands at the same height**, with a button beside it or without. The button has its own room, the
   same above it as below it when a line follows, and never pushes the title down.
8. **One line does one job.** The search in a list has no frame of its own: the popup is the frame, one line parts it from
   the list.
9. **A better system, not a fix for one screen.** When surfaces blend, the steps are wrong, not the screen.
10. **A badge has a soft outline**, a hint of an edge, a quarter as strong as it once was, and well under a button's. Its fill is dim too: a
    row of badges never outshines the name beside it *(picked)*. Without one it looked
    unfinished *(tried and taken back)*.
11. **The look itself is settled.** Other shapes (no cards, one framed panel, shadows) and slightly other greys were built
    and shown on real screens, and turned down: it stays as it is.
12. **A filter takes several values**: checkboxes, also with two options. Its pill and its list are as wide as what is in them.
13. **A popup is set off by its line and its shadow**, not by a lighter fill: in Dark it is nearly as dark as a card.
    The shadow is there to be seen, and stops well before it greys the rows further down.

## Settled: do not reopen

Undoing one of these needs the owner, not an argument.

- Two modes; Light keeps its dark sidebar. Three contrast levels, `balanced` first.
- Hovering a row lights it. A row ticked in Select Mode has no fill: the checkbox says it. Neither has a row
  that was clicked or whose details are open *(picked)*.
- Tables are paged, never scrolled inside or virtualized, and fit 1440px without sideways scroll.
- Filters are pills above their table. No tabs, toggles or segmented switches among them. Reset sits at the
  end of the first row, as an icon with a word *(picked)*, and keeps the sort *(picked)*.
- Actions on many rows live in one floating bar; the selection survives the action *(picked)*.
- Previews and quick edits are centred dialogs. No side sheets on desktop.
- Detail pages are read-only, with an Edit page beside them in the same order.
- A row has a menu or opens a page, not both, and never a button column.
- Buttons do not move or shrink when pressed. The hand cursor is for buttons, chips and rows that open.
- Tabs never sit in the page header. The top bar stays 50px and as narrow at its sides as it is *(picked)*.
- Status always has an icon or a word, never colour alone.
- Kickers (small capitals over a figure) are the one use of capitals.
- Three dots, not the ellipsis character. Sentence case. No full stop after an error or a label.
- Rule rows stay one line on a phone *(picked)*.
- Mono is for identifiers, never for dates or prose.

## Deciding an open question

Go down the list and stop at the first that separates the options.

1. **Safe and readable.** Contrast, focus, target size, keyboard, no lost work. Never traded away.
2. **Settled above, or a written rule.** Then it is not open.
3. **Nothing moves.** The option with less shift, less resizing, less re-ordering.
4. **One way.** The option that matches what the rest of the kit already does, even if another is slightly
   nicer on its own. If the better one should win everywhere, that is one change to the owner, everywhere.
5. **Fewer things.** The option that removes a line, a colour, a word, a size, a prop or a special case.
6. **Quieter.** Less contrast between parts that are not the point, as long as 1 holds.
7. **Denser, if it still breathes.** More of the answer on the first screen.
8. **Smaller change.** Still tied: leave it as it is.

Leave it as it is, too, when the gain needs explaining. A difference nobody would point at is not polish.

**Ask the owner** only when the answer would undo something settled, change what Ashy is for, remove a feature,
break a public prop, or when two options are both clearly good and look different on every screen.

## What it is not

- Not a marketing look: no gradients, glass, glow, large radii, big empty hero areas or accent-coloured panels.
- Not a component zoo: a part that no real screen needs does not belong.
- Not tied to one product: demo data and docs stay neutral. What only one panel needs stays in that panel.
- Not configurable for its own sake: a new option has to beat a good default.

## Known tensions

Real pulls in the history, with the current lean:

- **Quiet against readable.** Text was dimmed, then brightened, then dimmed. The rules' contrast floors are
  the limit; stay above them, and never dim the thing the user came to read.
- **Restyle against older rules.** The restyle (12px card gaps, 11px kickers, 15px card titles, 21px pills)
  is newer and wins where an older sentence disagrees. Correct the sentence.
- **Dense against roomy.** Neighbouring cards went from 24 to 8 to 12px. 12 is the answer for fixed cards; entry
  cards stand 8px apart, as under their filters *(picked)*.
- **Rules against exceptions.** The guides are long because every bug left a sentence. Prefer a check or a
  token over a new sentence, and delete the sentence a fix makes unnecessary.

## Not there yet

The kit still shows a pager over one page under a table and under cards with filters; the second point sent back
in panels wants it gone.

Open wishes found in the notes: a proper time and date-time picker (`FIX-034`), status columns sized from
their widest label instead of a class (`FIX-007`), an audit at 1920 to 3440px, and fewer tests that assert
class names (`FIX-011`).
