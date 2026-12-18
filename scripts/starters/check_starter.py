"""Cross-reference checks for a starter JSON (what zod can't see). Usage: python3 -I check_starter.py <file> [--human-services]"""
import json, re, sys

path = sys.argv[1]
human = '--human-services' in sys.argv
s = json.load(open(path))
errors, warns = [], []
LEAK = re.compile(r"\b(clients?|caseloads?|case ?(notes?|logs?)|providers?|acuity)\b", re.I)
DISCLAIMER = 'Pulse is a tracking aid, not your official record system.'

def refs(obj):
    """Every {"column": name} inside a JSON-string config."""
    out = []
    def walk(o):
        if isinstance(o, dict):
            if set(o.keys()) == {'column'}: out.append(o['column'])
            for v in o.values(): walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(obj); return out

def formula_names(text, names):
    """The column names a calculation's text uses ([Name] or a bare name, longest first), and the words that are no column."""
    by_len = sorted(names, key=lambda n: -len(n.strip()))
    used, unknown, i, low = [], [], 0, text.lower()
    while i < len(text):
        ch = text[i]
        if ch.isspace() or ch in '()+-*/\u00d7\u00f7\u2212\u00b7': i += 1; continue
        # "today": the day the value is read (ahead of bare column names, as the app reads it)
        if low.startswith('today', i) and not text[i - 1:i].isalnum() and not text[i + 5:i + 6].isalnum() and i + 5 <= len(text): i += 5; continue
        if ch == '[':
            j = text.find(']', i + 1)
            if j < 0: unknown.append(text[i:]); break
            inner = text[i + 1:j].strip()
            (used if inner.lower() in {n.strip().lower() for n in names} else unknown).append(inner); i = j + 1; continue
        m = next((n for n in by_len if n.strip() and low.startswith(n.strip().lower(), i) and not (text[i + len(n.strip()):i + len(n.strip()) + 1].isalnum() and n.strip()[-1:].isalnum())), None)
        if m: used.append(m); i += len(m.strip()); continue
        num = re.match(r'\$?(\d[\d,]*(\.\d*)?|\.\d+)%?', text[i:])
        if num: i += len(num.group(0)); continue
        if ch in 'xX' and not text[i + 1:i + 2].isalnum() and not text[i - 1:i].isalnum(): i += 1; continue
        j = i
        while j < len(text) and text[j] not in '()[]+-*/\u00d7\u00f7\u2212': j += 1
        unknown.append(text[i:j].strip()); i = max(j, i + 1)
    return used, unknown

def check_worked_out(lists, label):
    """Summary and calculated columns: the link, columns and formula they name exist in the file."""
    by_key = {l['key']: l for l in lists}
    def other_list(l, link):
        ln = link.strip().lower()
        for x in l.get('links', []):
            if x['label_forward'].strip().lower() == ln: return by_key.get(x['to'])
        for o in lists:
            for x in o.get('links', []):
                if x['to'] == l['key'] and x['label_backward'].strip().lower() == ln: return o
        return None
    for l in lists:
        own = [c for c in l['columns'] if c['column_type'] != 'link']
        for c in own:
            if c['column_type'] not in ('summary', 'formula'): continue
            cfg = json.loads(c['config']) if c.get('config') else {}
            where = f'{label}{l["key"]}.{c["name"]}'
            if c['column_type'] == 'summary':
                sm = cfg.get('summary')
                if sm is None: warns.append(f'{where}: summary with no settings (it arrives needing to be set up)'); continue
                own_dates = {x['name'].strip().lower() for x in own if x['column_type'] == 'date'}
                wi = sm.get('within') or {}
                if wi.get('period') == 'between':
                    if not wi.get('from') and not wi.get('to'): errors.append(f'{where}: a "between" period needs "from" or "to"')
                    for end in ('from', 'to'):
                        if wi.get(end) and wi[end].strip().lower() not in own_dates: errors.append(f'{where}: "{wi[end]}" is not a date column of {l["key"]}')
                # "archived": true counts archived linked records too (a balance archiving doesn't change)
                if 'archived' in sm and not isinstance(sm['archived'], bool): errors.append(f'{where}: summary "archived" must be true or false')
                elif sm.get('archived') and (sm.get('notes') or sm.get('show') == 'next_due'): errors.append(f'{where}: summary "archived" is for linked records, not notes or next_due')
                if sm.get('notes'):
                    if sm.get('show') != 'count': errors.append(f'{where}: a summary of notes can only count')
                    if sm.get('link'): errors.append(f'{where}: a summary of notes has no "link"')
                    if not sm['notes'].get('types'): errors.append(f'{where}: a summary of notes needs "types"')
                    continue
                o = other_list(l, sm.get('link', ''))
                if o is None: errors.append(f'{where}: summary link "{sm.get("link")}" is not a link of {l["key"]}'); continue
                ocols = {x['name'].strip().lower(): x for x in o['columns'] if x['column_type'] != 'link'}
                if sm.get('show') not in ('count', 'total', 'earliest', 'latest', 'last_value', 'next_due'): errors.append(f'{where}: summary show must be count, total, earliest, latest, last_value or next_due')
                if sm.get('show') != 'count':
                    v = ocols.get(str(sm.get('column', '')).strip().lower())
                    if v is None: errors.append(f'{where}: summary column "{sm.get("column")}" is not on {o["key"]}')
                    elif sm.get('show') == 'total' and v['column_type'] not in ('number', 'currency', 'formula', 'summary', 'file_count'): errors.append(f'{where}: "{v["name"]}" can\'t be added up')
                    elif sm.get('show') in ('earliest', 'latest') and v['column_type'] not in ('date', 'deadline', 'summary'): errors.append(f'{where}: "{v["name"]}" is not a date')
                    elif sm.get('show') == 'next_due' and not (json.loads(v['config']) if v.get('config') else {}).get('alert_rule_name'): errors.append(f'{where}: "{v["name"]}" has no deadline rule, so it has no next due date')
                    elif sm.get('show') == 'last_value':
                        if v['column_type'] == 'checkbox': errors.append(f'{where}: "{v["name"]}" can\'t be shown from another record')
                        bc = ocols.get(str(sm.get('by', '')).strip().lower())
                        if bc is None or bc['column_type'] != 'date': errors.append(f'{where}: summary "by" must be a date column of {o["key"]}')
                for key in ('where', 'and'):
                    if sm.get(key):
                        w = ocols.get(sm[key].get('column', '').strip().lower())
                        if w is None or w['column_type'] not in ('dropdown', 'status', 'checkbox'): errors.append(f'{where}: summary "{key}" column must be a dropdown, status or checkbox of {o["key"]}')
                if sm.get('within'):
                    d = ocols.get(sm['within'].get('column', '').strip().lower())
                    if d is None or d['column_type'] != 'date': errors.append(f'{where}: summary "within" column must be a date of {o["key"]}')
                    if sm['within'].get('period') in ('last_days', 'next_days') and not sm['within'].get('days'): errors.append(f'{where}: summary period needs "days"')
                aw = sm.get('andWithin')
                if aw:
                    d = ocols.get(str(aw.get('column', '')).strip().lower())
                    if d is None or d['column_type'] != 'date': errors.append(f'{where}: summary "andWithin" column must be a date of {o["key"]}')
                    elif sm.get('within') and str(sm['within'].get('column', '')).strip().lower() == str(aw.get('column', '')).strip().lower(): errors.append(f'{where}: summary "andWithin" must name a different date from "within"')
                    if aw.get('period') not in ('to_today', 'from_today', 'this_month', 'this_year', 'last_days', 'next_days'): errors.append(f'{where}: summary "andWithin" period must be to_today, from_today, this_month, this_year, last_days or next_days')
                    elif aw['period'] in ('last_days', 'next_days') and not aw.get('days'): errors.append(f'{where}: summary "andWithin" period needs "days"')
            else:
                fm = cfg.get('formula')
                if fm is None: warns.append(f'{where}: calculation with no settings (it arrives needing to be set up)'); continue
                text = fm.get('text', '')
                if re.search(r'\[#\d', text): errors.append(f'{where}: a template names columns, like [Rate], never by number'); continue
                if fm.get('result') not in ('number', 'currency'): errors.append(f'{where}: formula result must be number or currency')
                if not isinstance(fm.get('decimals'), int) or not 0 <= fm['decimals'] <= 4: errors.append(f'{where}: formula decimals must be 0 to 4')
                used, unknown = formula_names(text, [x['name'] for x in own])
                for u in unknown: errors.append(f'{where}: formula names "{u}", which is not a column of {l["key"]}')
                for u in used:
                    t = next(x for x in own if x['name'].strip().lower() == u.strip().lower())
                    if t['column_type'] not in ('number', 'currency', 'date', 'deadline', 'summary', 'formula', 'file_count'): errors.append(f'{where}: formula uses "{u}", a {t["column_type"]} column')
                    if t['name'] == c['name']: errors.append(f'{where}: a calculation can\'t use itself')
                if text.count('(') != text.count(')'): errors.append(f'{where}: brackets don\'t match')

def check_lists(lists, sample, label):
    keys = {l['key'] for l in lists}
    # Without activityTypes the built-in ones apply (note, visit, phone, email, meeting…): skip those checks
    act_types = ({a['key'] for a in s['activityTypes']} | {'note'}) if s.get('activityTypes') else None
    cols_by_list = {}
    link_names = {}
    # Backward link names, by the list they show on: a `link` entry in `columns` places one of these or a forward one
    back = {}
    for l in lists:
        for ln in l.get('links', []):
            if ln.get('showOnOther') is not False: back.setdefault(ln['to'], set()).add(ln['label_backward'].lower())
    # (list key, link column name lowercased) -> the list at the other end, for the link columns each list gets
    link_other = {}
    names_by_list = {}
    for l in lists:
        for ln in l.get('links', []):
            link_other[(l['key'], ln['label_forward'].lower())] = ln['to']
            if ln.get('showOnOther') is not False: link_other[(ln['to'], ln['label_backward'].lower())] = l['key']
    for l in lists:
        # A `link` entry in columns only places a link column (see the schema); it is not a column of its own
        hints = [c for c in l['columns'] if c['column_type'] == 'link']
        l = {**l, 'columns': [c for c in l['columns'] if c['column_type'] != 'link']}
        own_links = {ln['label_forward'].lower() for ln in l.get('links', [])} | back.get(l['key'], set())
        for h in hints:
            if h['name'].lower() not in own_links: warns.append(f'{label}{l["key"]}: link placement "{h["name"]}" matches no link column and is ignored')
        pos = [c['position'] for c in l['columns'] + hints]
        if len(pos) != len(set(pos)): warns.append(f'{label}{l["key"]}: column positions are not unique')
        names = [c['name'] for c in l['columns']]
        names_by_list[l['key']] = set(names)
        if len(names) != len(set(names)): errors.append(f'{label}{l["key"]}: duplicate column names')
        rules = {r['name'] for r in l.get('alertRules', [])}
        checklists = {c['name'] for c in l.get('checklists', [])}
        cols = set(names)
        for ln in l.get('links', []):
            if ln['to'] not in keys: errors.append(f'{label}{l["key"]}: link to unknown list {ln["to"]}')
            cols.add(ln['label_forward']); link_names.setdefault(l['key'], set()).add(ln['label_forward'])
        cols_by_list[l['key']] = cols
        for c in l['columns']:
            cfg = json.loads(c['config']) if c.get('config') else {}
            if cfg.get('alert_rule_name') and cfg['alert_rule_name'] not in rules: errors.append(f'{label}{l["key"]}.{c["name"]}: unknown rule {cfg["alert_rule_name"]}')
            if cfg.get('done_checklist_name') and cfg['done_checklist_name'] not in checklists: errors.append(f'{label}{l["key"]}.{c["name"]}: unknown checklist')
            if c['column_type'] in ('date',) and not cfg.get('alert_rule_name'): pass
        for r in l.get('alertRules', []):
            used = any((json.loads(c['config']).get('alert_rule_name') if c.get('config') else None) == r['name'] for c in l['columns'])
            if not used: warns.append(f'{label}{l["key"]}: rule "{r["name"]}" is not used by any column')
            for field in ('rule_config', 'rule_condition'):
                if r.get(field):
                    for name in refs(json.loads(r[field])):
                        if name not in set(names): errors.append(f'{label}{l["key"]} rule {r["name"]}: unknown column {name} in {field}')
            rc = json.loads(r['rule_config']) if r.get('rule_config') else {}
            if rc.get('missingWhenEmpty') is not None:
                kind = r.get('kind', 'interval')
                if rc['missingWhenEmpty'] is not True: errors.append(f'{label}{l["key"]} rule {r["name"]}: missingWhenEmpty must be true')
                elif kind not in ('interval', 'relative', 'sequence', 'calendar', 'meter', 'quota') or (kind == 'calendar' and not rc.get('fromColumnMonth')):
                    errors.append(f'{label}{l["key"]} rule {r["name"]}: missingWhenEmpty needs a rule that counts from a date (after this date, from another date, steps, or a yearly date from a column), a usage rule (its current reading) or a limited number (its end date)')
            elif rc.get('missingAllowDays') is not None or rc.get('missingFromColumnId') is not None:
                warns.append(f'{label}{l["key"]} rule {r["name"]}: missingAllowDays/missingFromColumnId do nothing without "missingWhenEmpty": true')
            # "Show as missing only when…": { columnId: { column }, op, values | number, and? }, only beside missingWhenEmpty
            mw = rc.get('missingWhen')
            if mw is not None:
                if rc.get('missingWhenEmpty') is not True: warns.append(f'{label}{l["key"]} rule {r["name"]}: missingWhen does nothing without "missingWhenEmpty": true')
                for part in [mw, *([mw['and']] if isinstance(mw, dict) and isinstance(mw.get('and'), dict) else [])]:
                    if not isinstance(part, dict) or not isinstance(part.get('columnId'), dict): errors.append(f'{label}{l["key"]} rule {r["name"]}: missingWhen needs a columnId {{"column": name}}'); continue
                    if part.get('op') not in ('is', 'is_not', 'empty', 'not_empty', 'has_date', 'gt', 'gte', 'lt', 'lte', 'eq'): errors.append(f'{label}{l["key"]} rule {r["name"]}: missingWhen op {part.get("op")} is not known')
                    elif part['op'] in ('gt', 'gte', 'lt', 'lte', 'eq') and not isinstance(part.get('number'), (int, float)): errors.append(f'{label}{l["key"]} rule {r["name"]}: missingWhen {part["op"]} needs a number')
        st = l.get('stage')
        if st:
            if st['column'] not in set(names): errors.append(f'{label}{l["key"]}: stage column missing')
            for o in st['options']:
                oe = o.get('onEnter') or {}
                if oe.get('stampColumn') and oe['stampColumn'] not in set(names): errors.append(f'{label}{l["key"]}: stamp column {oe["stampColumn"]} missing')
                if 'restamp' in oe and not isinstance(oe['restamp'], bool): errors.append(f'{label}{l["key"]}: onEnter restamp must be true or false')
                if oe.get('restamp') and not oe.get('stampColumn'): errors.append(f'{label}{l["key"]}: onEnter restamp needs a stampColumn')
                if oe.get('checklist') and oe['checklist'] not in checklists: errors.append(f'{label}{l["key"]}: onEnter checklist missing')
                if oe.get('activityType') and act_types is not None and oe['activityType'] not in act_types: errors.append(f'{label}{l["key"]}: onEnter activity type missing')
            # Moves by themselves: { when: overdue | step | number, column, (step), (op, number), to, from }
            stage_values = {o['value'].strip().lower() for o in st['options']}
            col_by_name = {c['name'].strip().lower(): c for c in l['columns']}
            rule_by_name = {r['name']: r for r in l.get('alertRules', [])}
            for mv in st.get('autoMoves', []):
                where = f'{label}{l["key"]} move by itself to {mv.get("to")}'
                if mv.get('when') not in ('overdue', 'step', 'number'): errors.append(f'{where}: when must be overdue, step or number'); continue
                c = col_by_name.get(str(mv.get('column', '')).strip().lower())
                if not c: errors.append(f'{where}: unknown column {mv.get("column")}'); continue
                for name in [mv.get('to', ''), *mv.get('from', [])]:
                    if str(name).strip().lower() not in stage_values: errors.append(f'{where}: "{name}" is not a stage')
                if mv['when'] == 'number':
                    if c['column_type'] not in ('number', 'currency', 'summary', 'formula', 'file_count'): errors.append(f'{where}: {c["name"]} is not a number')
                    if mv.get('op') not in ('eq', 'gt', 'lt', 'lte', 'gte'): errors.append(f'{where}: op must be eq, gt, lt, lte or gte')
                    if not isinstance(mv.get('number'), (int, float)) or isinstance(mv.get('number'), bool): errors.append(f'{where}: number must be a number')
                    if not mv.get('from'): errors.append(f'{where}: a move on a number needs "from"')
                else:
                    ccfg = json.loads(c['config']) if c.get('config') else {}
                    if not ccfg.get('alert_rule_name'): errors.append(f'{where}: {c["name"]} has no deadline rule')
                    elif mv['when'] == 'step':
                        r = rule_by_name.get(ccfg['alert_rule_name'])
                        steps = [s.get('label', '').strip().lower() for s in (json.loads(r['rule_config']).get('steps', []) if r and r.get('rule_config') else [])]
                        if str(mv.get('step', '')).strip().lower() not in steps: errors.append(f'{where}: the rule has no step {mv.get("step")}')
        for f in l.get('forms', []):
            for fld in f['fields']:
                if fld['kind'] == 'column' and fld['column'] not in set(names) and (l['key'], fld['column'].lower()) not in link_other: errors.append(f'{label}{l["key"]} form {f["name"]}: unknown column {fld["column"]}')
            if f.get('log_activity_type') and act_types is not None and f['log_activity_type'] not in act_types: errors.append(f'{label}form {f["name"]}: unknown activity type')
        if l.get('displayFormat'):
            for name in re.findall(r'\{([^}]+)\}', l['displayFormat']):
                if name not in set(names): errors.append(f'{label}{l["key"]}: displayFormat column {name} missing')
    # A form answer that also updates a linked record: `link` is a link column of this list, `column` is on the other list
    # (no `link`: another column of this list); a summary or calculation on a form is only shown: never required,
    # never passed on, never a place an answer goes, a starting value's question or a column to empty
    worked_out_lower = {l['key']: {c['name'].strip().lower() for c in l['columns'] if c['column_type'] in ('summary', 'formula')} for l in lists}
    col_info = {(l['key'], c['name'].strip().lower()): c for l in lists for c in l['columns'] if c['column_type'] != 'link'}
    link_cols = {}
    for (k, n) in link_other: link_cols.setdefault(k, set()).add(n)
    stages_by_list = {l['key']: {o['value'].lower() for o in (l.get('stage') or {}).get('options', [])} for l in lists}
    stage_col = {l['key']: l['stage']['column'].strip().lower() for l in lists if l.get('stage')}
    def options_of(c):
        try: opts = (json.loads(c['config']) if c.get('config') else {}).get('options', [])
        except Exception: opts = []
        return [(o if isinstance(o, str) else o.get('label', '')).lower() for o in opts]
    def as_list(x): return [] if x is None else x if isinstance(x, list) else [x]
    for l in lists:
        for f in l.get('forms', []):
            asked = {fld['column'].strip().lower() for fld in f['fields'] if fld['kind'] == 'column'}
            def check_when(w, where):
                c = col_info.get((l['key'], w['column'].strip().lower()))
                if w['column'].strip().lower() not in asked or not c or c['column_type'] not in ('dropdown', 'status', 'checkbox'):
                    errors.append(f'{where}: "{w["column"]}" is not a dropdown, status or checkbox question on this form'); return
                allowed = ['ticked', 'not ticked', 'yes', 'no', 'true', 'false'] if c['column_type'] == 'checkbox' else options_of(c)
                for v in w['is']:
                    if v.strip().lower() not in allowed: errors.append(f'{where}: "{v}" is not a choice of {c["name"]}')
            for fld in f['fields']:
                if fld['kind'] != 'column': continue
                where0 = f'{label}{l["key"]} form {f["name"]}'
                if fld['column'].strip().lower() in worked_out_lower[l['key']] and (fld.get('also') or fld.get('required') or fld.get('start') or fld.get('fixed') or fld.get('offer')):
                    errors.append(f'{where0}: "{fld["column"]}" is worked out by Pulse, so the form only shows it (no "required", "also", "start", "fixed" or "offer")')
                for a in as_list(fld.get('also')):
                    where = f'{where0}: also on {fld["column"]}'
                    other = l['key'] if a.get('link') is None else link_other.get((l['key'], a['link'].lower()))
                    if other is None: errors.append(f'{where}: "{a["link"]}" is not a link column of {l["key"]}')
                    elif a['column'] not in names_by_list.get(other, set()): errors.append(f'{where}: "{a["column"]}" is not a column of {other}')
                    elif a['column'].strip().lower() in worked_out_lower.get(other, set()): errors.append(f'{where}: "{a["column"]}" is worked out by Pulse, so a form can\'t update it')
                    elif a.get('link') is None and a['column'].strip().lower() in asked: errors.append(f'{where}: "{a["column"]}" is asked on this form too')
                    if a.get('when'): check_when(a['when'], where)
                st = fld.get('start')
                if st:
                    where = f'{where0}: start on {fld["column"]}'
                    other = link_other.get((l['key'], st['link'].lower()))
                    if other is None: errors.append(f'{where}: "{st["link"]}" is not a link column of {l["key"]}')
                    elif st['column'] not in names_by_list.get(other, set()): errors.append(f'{where}: "{st["column"]}" is not a column of {other}')
                    elif 'fullAmount' in st:
                        question = col_info.get((l['key'], fld['column'].strip().lower()))
                        source = col_info.get((other, st['column'].strip().lower()))
                        if st['fullAmount'] is not True or not all(c and c['column_type'] == 'currency' for c in (question, source)):
                            errors.append(f'{where}: fullAmount must be true and both columns must be currency')
                if fld.get('fixed') is not None or fld.get('offer'):
                    where = f'{where0}: {fld["column"]}'
                    c = col_info.get((l['key'], fld['column'].strip().lower()))
                    if not c or c['column_type'] not in ('dropdown', 'status'): errors.append(f'{where}: only a dropdown or status answer can be fixed or limited')
                    elif fld.get('fixed') is not None and fld.get('offer'): errors.append(f'{where}: both "fixed" and "offer"')
                    else:
                        for v in ([fld['fixed']] if fld.get('fixed') is not None else fld['offer']):
                            if v.strip().lower() not in options_of(c): errors.append(f'{where}: "{v}" is not a choice of {c["name"]}')
            # A form that also moves a record: `link` is a link column of this list (no `link`: the record itself), `stage` (and `onlyFrom`) are stages of that list
            for mv in as_list(f.get('move')):
                where = f'{label}{l["key"]} form {f["name"]}: move'
                other = l['key'] if mv.get('link') is None else link_other.get((l['key'], mv['link'].lower()))
                if other is None: errors.append(f'{where}: "{mv["link"]}" is not a link column of {l["key"]}'); continue
                if not stages_by_list.get(other): errors.append(f'{where}: {other} has no stage'); continue
                if mv.get('link') is None and stage_col.get(other) in asked: errors.append(f'{where}: the stage is asked on this form')
                for name in [mv['stage'], *mv.get('onlyFrom', [])]:
                    if name.lower() not in stages_by_list[other]: errors.append(f'{where}: "{name}" is not a stage of {other}')
                if mv.get('when'): check_when(mv['when'], where)
                # `dateFrom`: a date question on this form; the stage fills in its date with that answer instead of today
                if mv.get('dateFrom') is not None:
                    dc = col_info.get((l['key'], str(mv['dateFrom']).strip().lower()))
                    if str(mv['dateFrom']).strip().lower() not in asked or not dc or dc['column_type'] != 'date': errors.append(f'{where}: dateFrom "{mv["dateFrom"]}" is not a date question on this form')
            # A form that empties columns: `link` is a link column of this list (no `link`: the record itself), `columns` are on that list
            for cl in as_list(f.get('clear')):
                where = f'{label}{l["key"]} form {f["name"]}: clear'
                other = l['key'] if cl.get('link') is None else link_other.get((l['key'], cl['link'].lower()))
                if other is None: errors.append(f'{where}: "{cl["link"]}" is not a link column of {l["key"]}')
                else:
                    for name in cl['columns']:
                        n = name.strip().lower()
                        if n in worked_out_lower.get(other, set()): errors.append(f'{where}: "{name}" is worked out by Pulse, so a form can\'t empty it')
                        elif n == stage_col.get(other): errors.append(f'{where}: "{name}" is the stage; use a move instead')
                        elif cl.get('link') is None and n in asked: errors.append(f'{where}: "{name}" is asked on this form, so the form can\'t also empty it')
                        elif name not in names_by_list.get(other, set()) and n not in link_cols.get(other, set()): errors.append(f'{where}: "{name}" is not a column of {other}')
                if cl.get('when'): check_when(cl['when'], where)
    check_worked_out(lists, label)
    if not sample: warns.append(f'{label}no sample data'); return
    recs = sample.get('records', {})
    worked_out_by_list = {l['key']: {c['name'] for c in l['columns'] if c['column_type'] in ('summary', 'formula')} for l in lists}
    for k, rows in recs.items():
        if k not in keys: errors.append(f'{label}sample list {k} unknown'); continue
        for i, row in enumerate(rows):
            for col in row:
                if col not in cols_by_list[k]: errors.append(f'{label}sample {k}#{i}: unknown column {col}')
                elif col in worked_out_by_list.get(k, set()): errors.append(f'{label}sample {k}#{i}: "{col}" is worked out by Pulse and can\'t hold a value')
    def ref_ok(ref):
        k, i = ref.split('#'); return k in recs and int(i) < len(recs[k])
    for a in sample.get('activities', []):
        if not ref_ok(a['record']): errors.append(f'{label}activity record {a["record"]} missing')
        if act_types is not None and a['type'] not in act_types: errors.append(f'{label}activity type {a["type"]} unknown')
    for ln in sample.get('links', []):
        if not ref_ok(ln['from']) or not ref_ok(ln['to']): errors.append(f'{label}link {ln} record missing')
        elif ln['link'] not in link_names.get(ln['from'].split('#')[0], set()): errors.append(f'{label}link name {ln["link"]} not defined on {ln["from"].split("#")[0]}')
    for h in sample.get('history', []):
        if not ref_ok(h['record']): errors.append(f'{label}history record {h["record"]} missing')
        elif h['column'] not in cols_by_list[h['record'].split('#')[0]]: errors.append(f'{label}history column {h["column"]} missing')
    for a in sample.get('appointments', []):
        if not ref_ok(a['record']): errors.append(f'{label}appointment record {a["record"]} missing')
        if a.get('type') and act_types is not None and a['type'] not in act_types: errors.append(f'{label}appointment type {a["type"]} unknown')
    for st in sample.get('stepsDone', []):
        if not ref_ok(st['record']): errors.append(f'{label}stepsDone record missing')
    # deadline spread: overdue / within 7 days / later
    offs = [v['daysFromToday'] for rows in recs.values() for row in rows for v in row.values() if isinstance(v, dict)]
    if offs and not (any(o < -30 for o in offs) and any(-30 <= o <= 30 for o in offs)): warns.append(f'{label}sample dates may not spread across overdue / soon / later')

if 'variants' in s:
    for v in s['variants']:
        check_lists(v['lists'], v.get('sampleData') or s.get('sampleData'), f'[{v["key"]}] ')
else:
    check_lists(s['lists'], s.get('sampleData'), '')

# Letters' tables of linked records ({{table: Link | show A, B as Heading | total B | then Own column ...}}, or merged from
# several links: {{table: from Link, date D, about A, adds X | from Other, date D, takes off Y | ...}}; src/shared/letterTable.ts):
# the link must be a link of some list, and the columns its parts name must be on the lists at each end
TABLE_RE = re.compile(r'\{\{\s*(table\s*:[^{}\n]{1,1500}?)\s*\}\}', re.I)

def col_names(x):
    return sorted((c['name'] for c in x['columns'] if c['column_type'] != 'link'), key=lambda n: -len(n))

def lead(text, cols):
    t = text.strip().lower()
    return next((n for n in cols if t.startswith(n.strip().lower()) and t[len(n.strip()):len(n.strip()) + 1] in ('', ' ', ',')), None)

def each_name(text, cols):
    rest = text.strip()
    while rest:
        n = lead(rest, cols)
        if n is None: return rest.split(',')[0]
        rest = rest.strip()[len(n.strip()):].strip().lstrip(',').strip()
    return None

def strip_heads(text):
    # "Date as Day, Site.Address as Property": the columns without their own headings
    return ', '.join(re.sub(r'\s+as(\s+.*)?$', '', x.strip(), flags=re.I) for x in text.split(','))

def merged_problem(parts, l, lists, sides):
    # {{table: from Charges, date Date, about Item, adds Amount | from Payments, ... | period this month | running total ...}}
    lower_parts = [q.lower() for q in parts]
    for p in parts:
        if not p.lower().startswith('from '): continue
        body = p[5:].strip()
        side = next(((lab, k) for lab, k in sorted(sides, key=lambda s: -len(s[0])) if body.lower().startswith(lab.strip().lower()) and body[len(lab.strip()):len(lab.strip()) + 1] in ('', ',', ' ')), None)
        if side is None: return f'no list has a link called "{body.split(",")[0]}"'
        other = next(o for o in lists if o['key'] == side[1])
        items = [x.strip() for x in body[len(side[0].strip()):].split(',')][1:]
        words = set()
        for it in items:
            w = next((w for w in ('date ', 'about ', 'adds ', 'add ', 'takes off ', 'take off ', 'only ') if it.lower().startswith(w)), None)
            if w is None:
                if 'only' in words: continue   # "is one of A, B" values after an only
                return f'"{it}" in "{p}" is not date, about, adds, takes off or only'
            words.add(w.strip().split(' ')[0])
            if w not in ('only ', 'about ') and lead(it[len(w):], col_names(other)) is None: return f'"{it}" names no column of {other["key"]}'
        if 'date' not in words: return f'"{p}" has no date'
        if not words & {'adds', 'add', 'takes', 'take'}: return f'"{p}" has no amount that adds or takes off'
    if any(q.startswith('show ') or q.startswith('only ') for q in lower_parts): return 'a table from several links says what each shows in its "from" parts'
    if any(q == 'carried forward' or q.startswith('carried forward ') for q in lower_parts):
        if not any(q.startswith('running total') for q in lower_parts) or not any(q.startswith('period ') or q.startswith('carried forward from ') for q in lower_parts):
            return 'a balance carried forward needs a running total and a period (or "carried forward from" a number)'
    for p in parts:
        if p.lower().startswith('then ') and lead(p[5:], col_names(l)) is None: return f'"{p}" names no column of {l["key"]}'
    return None

def table_problem(key, lists):
    parts = [p.strip() for p in re.sub(r'^table\s*:', '', key, flags=re.I).split('|')]
    best = None
    for l in lists:
        sides = [(x['label_forward'], x['to']) for x in l.get('links', [])] + [(x['label_backward'], o['key']) for o in lists for x in o.get('links', []) if x['to'] == l['key']]
        other_key = next((k for lab, k in sides if lab.strip().lower() == parts[0].lower()), None)
        if other_key is None and parts[0].lower().startswith('from '):
            problem = merged_problem(parts, l, lists, sides)
            if problem is None: return None
            if best is None or 'no list has a link' in best: best = problem
            continue
        if other_key is None:
            best = best or f'no list has a link called "{parts[0]}"'
            continue
        other = next(o for o in lists if o['key'] == other_key)
        problem = None if any(p.lower().startswith('show ') for p in parts[1:]) else "it doesn't say which columns to show"
        # Columns one link away, "Link.Column", through a link of the linked list that gives each of its records at most one
        far = [f'{x["label_forward"]}.{n}' for x in other.get('links', []) if x.get('cardinality', 'many_to_one') != 'many_to_many'
               for o in lists if o['key'] == x['to'] for n in col_names(o)] \
            + [f'{x["label_backward"]}.{n}' for o in lists for x in o.get('links', []) if x['to'] == other['key'] and x.get('cardinality', 'many_to_one') == 'one_to_one' for n in col_names(o)]
        lower_parts = [q.lower() for q in parts[1:]]
        if any(q == 'carried forward' or q.startswith('carried forward ') for q in lower_parts) and not (any(q.startswith('running total ') for q in lower_parts) and any(q.startswith('period ') or q.startswith('carried forward from ') for q in lower_parts)):
            problem = problem or 'a balance carried forward needs a running total and a period (or "carried forward from" a number)'
        for p in parts[1:]:
            lp = p.lower()
            for word in ('show ', 'total '):
                if lp.startswith(word):
                    bad = each_name(strip_heads(p[len(word):]) if word == 'show ' else p[len(word):], sorted(col_names(other) + (far + [f.replace('.', ': ', 1) for f in far] if word == 'show ' else []), key=lambda n: -len(n)))
                    if bad: problem = problem or f'"{bad}" is not a column of {other["key"]}'
            for word, x in (('only ', other), ('period ', other), ('sort ', other), ('running total ', other), ('then ', l)):
                if lp.startswith(word) and lead(p[len(word):], col_names(x)) is None: problem = problem or f'"{p}" names no column of {x["key"]}'
        if problem is None: return None
        best = problem
    return best or 'it fits none of the lists'

# "Export for your bookkeeper" matches (lists[].bookkeeperExports, src/shared/bookkeeper.ts): columns by name on their own list
BOOKKEEPER_DESTINATIONS = ('qbo_bank_3', 'qbo_bank_4', 'qbo_invoices', 'plain')
BOOKKEEPER_ROLES = ('date', 'amount', 'moneyIn', 'moneyOut', 'payee', 'description', 'reference', 'category', 'due')
for set_lists in ([v['lists'] for v in s['variants']] if 'variants' in s else [s['lists']]):
    for l in set_lists:
        names = {c['name'].strip().lower() for c in l['columns']} | {x['label_forward'].strip().lower() for x in l.get('links', [])} \
            | {x['label_backward'].strip().lower() for o in set_lists for x in o.get('links', []) if x['to'] == l['key']}
        for b in l.get('bookkeeperExports', []):
            if b.get('destination') not in BOOKKEEPER_DESTINATIONS: errors.append(f'{l["key"]}: bookkeeper export "{b.get("name")}" has an unknown destination')
            cols = b.get('columns', {})
            if not cols.get('date'): errors.append(f'{l["key"]}: bookkeeper export "{b.get("name")}" has no date column')
            if not (cols.get('amount') or cols.get('moneyIn') or cols.get('moneyOut')): errors.append(f'{l["key"]}: bookkeeper export "{b.get("name")}" has no amount column')
            for role in BOOKKEEPER_ROLES:
                n = cols.get(role)
                if isinstance(n, str) and n.strip().lower() not in names: errors.append(f'{l["key"]}: bookkeeper export "{b.get("name")}" names "{n}", not a column of {l["key"]}')

for set_lists in ([v['lists'] for v in s['variants']] if 'variants' in s else [s['lists']]):
    for d in s.get('documentTemplates', []):
        for m in TABLE_RE.finditer(d['content']):
            pr = table_problem(m.group(1), set_lists)
            if pr: errors.append(f'letter "{d["name"]}": table {m.group(0)[:60]}...: {pr}')

# Updates (6c): a version's notes are for that version or an earlier one, once each; notes without a version can't be shown
if s.get('changes') and 'version' not in s: warns.append('changes without a version: they are only shown when a file says which version it is')
seen_versions = set()
for c in s.get('changes', []):
    if 'version' in s and c['version'] > s['version']: errors.append(f'changes for version {c["version"]}, but the file is version {s["version"]}')
    if c['version'] in seen_versions: errors.append(f'changes for version {c["version"]} listed twice')
    seen_versions.add(c['version'])

if not human:
    text = json.dumps(s, ensure_ascii=False)
    for m in set(m.group(0).lower() for m in LEAK.finditer(text)):
        errors.append(f'human-services word leaks: "{m}" (rename it, or the catalog test needs allowWords / humanServices)')
print('ERRORS:' if errors else 'no errors', *errors, sep='\n  ')
if warns: print('warnings:', *warns, sep='\n  ')
print('disclaimer in description:', DISCLAIMER in s['description'])
sys.exit(1 if errors else 0)
