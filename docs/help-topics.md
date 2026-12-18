# Writing help topics

The "How do I…?" help box (F1, or Help at the top) answers questions from
topics: plain data in `src/shared/help/topics/`, one file per area, searched on
the computer by `src/shared/help/rank.ts`. This page is for whoever adds a
feature and has to make the help box know about it.

The rule: **if a person can do it, there is a topic for it; if a template file
can use it, a topic says how to make it by hand.** Tests hold both (see the end).

## Adding a topic

Pick the area's file (`columns.ts`, `deadlines.ts`, `links-board-forms.ts`,
`reports-dashboard.ts`, `safety-settings.ts`, …) and add an entry to its array.
The shape is `HelpTopic` in `src/shared/help/types.ts`:

```ts
{
  id: 'form-start',                       // unique, short, area-prefixed
  area: 'forms',                          // one of HELP_AREAS
  title: 'Start a form question from a value on a linked {record}',
  intro: 'One or two sentences: what it is and when you would use it.',
  steps: ['Numbered steps in plain words.', 'Quote labels exactly: "Start this from a linked {record}".'],
  asks: ['prefill a form answer from the linked record', 'start with the last reading', 'at least three ways of asking'],
  words: ['prefill', 'default', 'synonyms and common misspellings'],
  screens: ['grid', 'profile'],           // where it is most likely wanted (nudges ranking)
  feature: 'forms',                       // only when this feature switch is on
  go: GRID,                               // "Take me there"
  guide: [...formsDialog, editForm, step(label('Start this from a linked {record}'), 'What to do.', 'What it is for.', 'What happens next.')],
  needs: ['form', 'link'],                // what must exist first (see "A blank workspace" below)
  sections: { options: FORM_OPTIONS, why: ['…'], mistakes: ['…'] },  // the deeper parts (below)
  related: ['form-also', 'form-fill'],
}
```

Write with the vocabulary tokens (`{record}`, `{a record}`, `{record:many}`,
`{list}`, `{activity}`, `{stage}` …), never "client" or "case note": the topic
is shown in the workspace's own words and indexed in the general ones.

Things that trip the tests:

- **Every way of asking must find its own topic first** (title and each
  `asks`). If one loses to a neighbour, make the ask more specific, or move a
  shared word out of `words`, rather than deleting it.
- **Every double-quoted label must exist in the renderer source** (comments
  are ignored; `{word}` tokens are cut out and the pieces checked). Example
  values that aren't controls go in curly quotes: ‘Paid so far’, ‘Take a payment’.
  A label the app builds from pieces won't be found: describe it without quotes.
- A topic needs an intro, steps, three asks, a place (`go`) and at least one
  guide step, each with `do`, `why` and `next`.
- A file-only thing (something no screen can make) gets `fileOnly: true`, and
  says so plainly.

When an older FAQ entry (`src/renderer/views/help/faqData.tsx`) is added, give
it a line in `src/renderer/views/help/faqFold.ts` naming the topic that answers
it; the topic then shows the entry's longer answer under "More about this".

"Build it yourself" paths (`HELP_PATHS` in `topics/index.ts`) list topics in
order; add a new topic to the path where someone building a setup would need it.

## Sections: the deeper parts under a topic

A topic opens short: what it is, the steps, "Show me" and "Take me there".
That short version must stand on its own. Under it, `sections` holds the
deeper parts, each shown as a heading that opens on its own (closed to start
with, one open at a time; a heading only appears when the topic has that part):

| Key | Heading | What goes in it |
|-|-|-|
| `why` | Why you would use this | the problem it solves, with an example from ordinary work (paragraphs) |
| `fits` | How it fits with the rest | what else it affects: the dashboard, reports, letters, the board (paragraphs) |
| `options` | The options, one by one | one `OptionHelp` per choice on the screen it leads to (below) |
| `examples` | Examples | worked cases: `{ goal, steps, example, tryTopic? }` (the old recipes) |
| `mistakes` | Common mistakes and how to undo them | what goes wrong and how to put it right (paragraphs) |
| `not` | What it does not do | so nobody expects it to (paragraphs) |
| `related` | Related things you can ask | more questions, each run as a search; the topic's `related` topics are listed here too |

Each paragraph is one string, in the vocabulary tokens like the rest of the
topic; quoted labels are checked against the source the same way. The search
reads sections at a lower weight than the title and the ways of asking
(`SECTION_WEIGHT` in `rank.ts`, below the intro's), and when a question is
found mostly in one section that section opens with the answer. The window
remembers which kind a person opens most (localStorage, after three opens)
and starts with that one open. Keys: Enter or Space opens a heading, the up
and down arrows (and Home, End) move between headings, and each part is a
region named by its heading.

Twenty of the most-asked topics have `why`, `fits`, `mistakes` and `not` as
the pattern (`rec-add`, `rec-trash`, `list-new`, `col-add`, `dl-make-rule`,
`dash-what`, `import-spreadsheet`, `backup-how`, `form-make`, `report-new` …);
the rest get theirs in the deep pass, read by a reviewer. A test keeps at
least twenty.

## Explaining a settings screen

A topic that leads to a screen with choices carries `sections.options`: one
`OptionHelp` per choice, `label` exactly as the screen shows it, then `does`,
`when`, and where useful `elsewhere` (what it changes in other parts of the
app) and `not` (what it doesn't do). Choices that combine (deadline rules
above all) also get `sections.examples`: a goal in the person's terms, the
settings to choose, and a worked example.

Put the "?" on the screen itself so people find the explanation where they are:

```tsx
import { ExplainOptions } from '../help/ExplainOptions'
<ExplainOptions topic="set-year-start" />
```

It opens the help window at that topic with "The options, one by one" open. Option labels are checked
against the source like quoted labels (a few that describe a group of controls
are listed in `tests/renderer/help/faqLabelsExist.test.ts`).

## A blank workspace: what a topic needs first

Someone who has just started has no lists, no records, and Letters, Forms
and the board switched off; every question must still get somewhere. So
every built-in topic declares `needs` (an empty list when it needs nothing),
from `GUIDE_NEEDS` in `types.ts`:

| Need | Means | Made by the guide of |
|-|-|-|
| `list` | at least one list | `list-new` |
| `secondList` | two lists (to link) | `list-new` |
| `dateColumn` | a date column | `col-date` |
| `board` | a list with stages | `stage-setup` |
| `link` | two lists linked | `link-setup` |
| `record` | at least one record | `rec-add` |
| `recordPage` | a record, to open its page | `rec-add` |
| `form` | a form | `form-make` |
| `letter` | a letter template | `letter-template` |
| `rule` | a date column with a deadline rule | `dl-add-rule` |

A topic's `feature` is a need too: switched off, its guide is `set-features`.
Declare the need nearest to the topic (`form-also` needs `form` and `link`,
not `list`): the guide that makes it declares its own needs, and the chain
is walked one at a time (`NEED_TOPIC` and `planGuide()` in `needs.ts`).

When a need is unmet the topic says "Before this, you need …" with "Show me
how to do that first"; "Show me" does the same. The prerequisite's bubble
says what it is for, its last button is "Done, carry on", and the help box
then reads the setup again and carries on with the topic asked for (running
the next prerequisite if one is still missing). If the person didn't make
the thing, it opens the topic in the window instead of going round again.
On a workspace with no lists, This setup is a "where to begin" path
(`BEGIN_TOPICS` in `SetupSection.tsx`).

`tests/help/blankWorkspace.test.ts` runs every topic's chain from a
brand-new workspace and from one with an empty list: each must complete or
lead through its prerequisites to completion. It also fails when a guide on
a record's page doesn't need a record, or a guide on the open list needs
nothing. A new need: add it to `GUIDE_NEEDS`, `NEED_TOPIC`, `NEED_WORDS`,
`needMet`, `needStateOf` and `GIVES`; the compiler finds the maps.

## Guide steps ("Show me")

`step(target, do, why, next, place?)` from `topics/helpers.ts`. The guide navigates and points. The pointer never clicks or types.
An optional "Do this step for me" button runs a built-in quick action only
when the person chooses it. The text beside the button explains the change.
Everyday mode hides setup changes. A `place` on a step takes the person to
the right screen. The topic's `needs` say what has to exist for it to work.

Targets, best first:

| Target | Finds | Notes |
|-|-|-|
| `label('Use a form')` | a control whose visible text or accessible name is this (tokens allowed) | the usual choice; checked against the source |
| `tour('settings-backup-tab')` | an element with `data-tour="…"` | for things with no stable label |
| `css('[data-settings-tab="appearance"]')` | any selector | rare; ids and attributes are checked against the source |
| `tabStep('appearance', 'Appearance', why)` | the Settings tab, with the place set | first step of a settings guide |

Named targets, for topics made at runtime (ids differ between computers, so
these name things and are found when the guide runs; case doesn't matter):

| Target | Points at |
|-|-|
| `{ list: 'Units' }` | the list's entry in the sidebar |
| `{ list: 'Units', column: 'Paid through' }` | that column's header |
| `{ list: 'Units', form: 'Take a payment' }` | the form in "Use a form" |
| `{ list: 'Units', stage: 'Rented' }` | that lane on the list's board |
| `{ list: 'Units', firstRecord: true }` | the list's first record |
| `{ report: 'Rent owed' }` | the report's card on Reports |

The renderer matches named controls by their exact names. Keep the
`data-help-list`, `data-help-report`, `data-help-letter` and
`data-help-checklist` markers on the buttons that open those entries.
Form buttons and questions use `data-help-form` or `data-help-column` with
`data-help-grid` for the list. Board lanes use `data-lane-key` because their
accessible names also include a changing count. These markers belong to the
app. Template files still use the named targets in the table.

A name that no longer exists is said plainly ("There's no list called … in
this setup any more") and the guide carries on.

## Runtime topics: "This setup" and a template's own

The help window opens on **This setup**, made from the open workspace with no
authoring: `src/main/help-setup.ts` reads the lists, boards, rules, forms
(their "also", moves, starting values, fixed or limited answers and emptying,
in the sentences `src/shared/forms.ts` uses on screen), each rule's "only
when" and whether it is "Due while this is empty", saved bookkeeper choices,
reports, checklists and letters into a `SetupSummary` (channel `help:setup-summary`), and
`setupTopics()` in `src/shared/help/setup.ts` turns it into topics with ids
`setup:<kind>:…`. A new kind of thing a setup can hold goes into both.

A template's help tips are stored when the file is applied (migration 053,
`template_tips`, `src/main/template-tips.ts`; since 055 the parts beyond the
title and body in its `guide` column) and read over `starter:tips-list`
(`IPC.TEMPLATE_TIPS_LIST`, registered in `ipc-starters.ts`). `tipTopic()`
turns each into a topic (`tip:<id>`) shown under "Tips from your template"
and searched with the rest. Notes written in the app ("Write a help note for
this setup…", `help:note-save` / `-delete` / `-restore`) are the same rows
with `written_here = 1` and topic ids `note:<id>`, under "Your help notes".
"Save my setup as a template file…" writes both, whole.

### A template's own guide (`helpTips` in the file)

A plain tip is `{ "title", "body" }`, as before. A full one is a help topic
of its own (`src/shared/starters/helpTips.ts`):

```json
{
  "title": "Every day: move firings along the board",
  "body": "Each morning, move each firing to the stage it is at, so the board shows what is in the kiln.",
  "asks": ["move a firing to cooling", "what is in the kiln today", "update the kiln board"],
  "when": "every-day",
  "steps": [
    { "do": "Open Firings and show it as a board.", "why": "Each lane is one stage.", "next": "The board shows its lanes.", "target": { "list": "Firings" } },
    { "do": "Drag a cooled firing to Unloaded.", "why": "Unloaded counts as done.", "next": "Its card moves.", "target": { "list": "Firings", "stage": "Unloaded" } }
  ],
  "sections": { "why": ["…"], "mistakes": ["Moved one too far: drag it back, or press Undo."] },
  "covers": ["Loading", "Firing", "Cooling", "Unloaded", "Unloading"]
}
```

- `asks`: the questions someone would type, at least three for a full topic.
- `intro` (optional): a short "what it is" when `body` is longer.
- `steps`: each with `do`, `why` and `next`; a `target` (by name: `list`,
  plus at most one of `column`, `form`, `stage`, `firstRecord`; or `report`)
  makes the step part of "Show me".
- `when`: `first-day`, `every-day`, `each-week`, `each-month`,
  `end-of-season`, `end-of-year` or `something-wrong`.
- `sections`: as in "Sections" above (`examples` may leave out `steps`).
- `covers`: the names of the forms, reports, stages, rules, letters and
  checklists it explains, and of the columns whose moves along the board by
  themselves (`stage.autoMoves`) or next-due summaries it explains. `list`:
  the list "Take me there" opens.

An update treats a changed step, ask or section as new wording (the
fingerprint includes the parts only when a tip has any, so plain tips are
unchanged). The worked example is `tests/fixtures/templates/kiln-studio-guide.pulse`.

### Checking a guide

`npx tsx scripts/starters/check_guide.ts <file.pulse>` (`--json` for the
report as data; exit 1 when there is something to fix; rules in
`src/shared/help/guideCheck.ts`) lists every form, report, board stage,
deadline rule, letter and checklist no tip covers (by `covers` or a step's
target), every move by itself whose column no tip names, every summary
showing "The next due date of a deadline" that no tip names and that has no
"What this column is for" of its own, every tip naming something the file doesn't have, every full topic
with fewer than three `asks`, and the standard topics a sold setup should
have: "Start here" (`first-day`), a daily routine (`every-day`), a month-end
or season-end routine (asked for only where the setup has requirements,
monthly or yearly reports, a bookkeeper's file or its own year start), and
"What this does not do" (a title saying so).

A full runtime topic has the built-in shape, with area `setup` and named
targets. The worked example is `tests/fixtures/templates/help-box-topics.json`,
written against `puppet-workshop-v2.pulse`:

```json
{
  "id": "tpl:send-on-tour", "area": "setup", "title": "Send a puppet on tour",
  "intro": "When a puppet leaves for a tour, move it to Touring on the board…",
  "steps": ["Open Puppets.", "Open \"Show\" and pick Board.", "Drag the puppet to Touring."],
  "asks": ["send a puppet on tour", "a puppet is going on tour", "move a puppet to touring"],
  "go": { "screen": "grid", "list": "Puppets" },
  "guide": [
    { "target": { "list": "Puppets" }, "do": "Click Puppets in the sidebar.", "why": "Every puppet is listed there.", "next": "The list opens." },
    { "target": { "list": "Puppets", "stage": "Touring" }, "do": "Drag the puppet into Touring.", "why": "Touring holds the puppets that are away.", "next": "Its card moves to the Touring lane." }
  ]
}
```

`runtimeTopicProblems(topic, setup)` is the check: parts present, three ways
of asking, every named list, column, form, stage and report in the setup, and
labels either a name in the setup or a control the app has.

## Template-file coverage (build it yourself)

`templateFeatures()` in `src/shared/help/coverage.ts` lists every feature one
template file uses as a key (`column:date`, `rule.config.everyColumnId`,
`form.move:self`, `form.also.when`, `report.bucket:quarter`, `file.yearStartsIn` …).
It reads most parts generically (every key of the file, a list, a column's
settings, a rule's settings, a form, a question, a report and its settings),
so a key added to the format shows up on its own. `FEATURE_TOPICS` maps each
key to the topic(s) that say how to make it by hand. Things nobody can make in
the app yet are in `FILE_ONLY_FEATURES` and must map to a `fileOnly` topic
(`tpl-file-only`, `tpl-sample-data`).

When you add a field to the template file format:

1. Add a fixture that uses it (or extend the inline file in
   `tests/help/coverage.test.ts`) and run `npm test -- tests/help/coverage.test.ts`.
2. It fails with one line per missing key, naming the key and where to add it.
3. Add the key to `FEATURE_TOPICS`, pointing at a topic that explains it;
   write the topic if there isn't one. If only a file can bring it, add it to
   `FILE_ONLY_FEATURES` too and say so in `tpl-file-only`.

The same test also runs on any other `.pulse` files when `PULSE_TEMPLATES_DIR`
names their folder: `PULSE_TEMPLATES_DIR=/path/to/templates npm test -- tests/help`.

## How the tests police it

| Test | Holds |
|-|-|
| `tests/help/topics.test.ts` | unique ids, every area has topics, every topic whole, each ask finds its topic first, related/paths/recipes exist, the question replay (`tests/help/questions.ts`) at 87 % first and 98 % in the top three |
| `tests/help/guideTargets.test.ts` | every `tour` mark and `css` selector is set somewhere in the renderer; every place is a real screen and tab |
| `tests/renderer/help/faqLabelsExist.test.ts` | every quoted label, guide label target and option label exists; every FAQ entry is folded into a topic |
| `tests/help/coverage.test.ts` | every feature in every fixture template (and `PULSE_TEMPLATES_DIR`) maps to a topic; file-only ones to a `fileOnly` topic |
| `tests/help/runtimeTopics.test.ts` | "This setup" topics and a template's own topics resolve against their setup |
| `tests/help-setup.test.ts` | "This setup" read from a real workspace; stored tips shown and found by search |
| `tests/help/blankWorkspace.test.ts` | every topic declares its needs; every chain from a blank workspace and from one empty list completes |
| `tests/help/guideCheck.test.ts`, `tests/template-tips.test.ts` | the guide checker; full tips stored, updated and saved; help notes saved, deleted and put back |
| `tests/renderer/help/helpBox.test.tsx`, `tests/renderer/a11y/helpContrast.test.ts` | the window, the guide and the bubble in the renderer; contrast in both themes |

Add real questions from support calls to `tests/help/questions.ts`, phrased
the way the person said them, not the way a topic is written. To see what
misses: `HELP_REPLAY_REPORT=1 npm test -- tests/help/topics.test.ts --silent=false`.
