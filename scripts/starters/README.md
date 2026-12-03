# Writing a template file

A template file (`.pulse`, format 2.0, `"type": "workspace"`) is a whole setup someone can open in Pulse: lists with their columns, deadline rules, checklists, stages, links, forms, letters, reports and words, plus optional sample data. Pulse ships none of its own; people open one from setup ("Open a template file…") or Settings → Words & features.

The format is defined (and checked) by `src/shared/starters/schema.ts` (`parseStarter`). The quickest way to start is to build the setup in Pulse and save it with Settings → Words & features → More settings → "Save my setup as a template file…", then edit the JSON. Small examples of most parts of the format are in `tests/fixtures/templates/`.

Check a file before you share it:

```bash
npx tsx scripts/starters/validate-starter.ts my-setup.pulse        # the schema, as Pulse reads it
python3 -I scripts/starters/check_starter.py my-setup.pulse        # column names, rules, sample data, leak words (--human-services to allow those words)
```

Then open it in Pulse (a test workspace) and look at it with its sample data: past dates on finished work showing as overdue is the usual mistake (hide them with a stage `rule_condition`).

A list's `links` make link columns at the far right. To put one elsewhere (or make it wider), add a `column_type: 'link'` entry to that list's `columns` with the link's name (forward or backward label), a `position` and optionally a `width`; give every column and hint a unique position, and don't count hints as columns.

Summary and calculated columns name everything they use, in the column's `config`:

```json
{ "name": "Covered through", "column_type": "summary", "position": 7,
  "config": "{\"summary\":{\"link\":\"Cards\",\"show\":\"earliest\",\"column\":\"Expires\",\"where\":{\"column\":\"Status\",\"op\":\"is\",\"values\":[\"Active\"]}}}" }
{ "name": "Bill", "column_type": "formula", "position": 11,
  "config": "{\"formula\":{\"text\":\"([This reading] - [Last reading]) * [Rate]\",\"result\":\"currency\",\"decimals\":2}}" }
```

A summary's `link` is the link's name as seen from its own list (a `label_forward` of its `links`, or the `label_backward` of another list's link to it); `show` is `count`, `total`, `earliest` or `latest`; `column` (not for `count`), `where` (a dropdown, status or checkbox column of the other list; a checkbox uses `["true"]`) and `within` (`{ "column": "Visit date", "period": "this_month" | "this_year" | "last_days" | "next_days", "days": 365 }`) are on the other list. A formula's `text` names this list's columns in `[ ]`, with `+ - * /`, brackets and numbers; `result` is `number` or `currency`, `decimals` 0 to 4. Both checkers refuse a name the file doesn't have. Sample data never gives them a value.
