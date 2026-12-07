#!/usr/bin/env python3
"""Prints, as text lines, what the trial rules make of the stores' pages, for a gap check against the platform (nothing is written anywhere).
Run after extract.py, report2.py and plan.py in the same folder (see tools/catalog-trial/README.md).
  ITEM|<json [brand, name, size_ml, price, available 1/0, gender, handle, store]>   what the ONE door would be sent (a perfume of a brand that has a card, or one that waits)
  REJ|<store>|<handle>|<reasons, joined by +>|<title>                               what the rules cannot place, and why (the store's own page lacks it or it is not a plain perfume)"""
import collections, json, re, unicodedata

def nk(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', '', re.sub(r"\((?:new|old)\s*batch\)", '', s))

sent = set()
for p in json.load(open('plan.json', encoding='utf-8'))['products']:
    for k, ls in p['sizes'].items():
        for l in ls:
            sent.add(l['handle'])
            print('ITEM|' + json.dumps([p['brand'], p['name'], int(float(k)), l['price'], 1 if l['available'] else 0, p['gender'] or '', l['handle'], l['store']], ensure_ascii=False, separators=(',', ':')))
rows = json.load(open('waiting.json', encoding='utf-8'))
key = lambda st, r: (st, nk(r['waiting_brand']), nk(r['clean']), int(r['size_ml']))
count = collections.Counter(key(st, r) for st, r in rows)
for st, r in rows:
    if count[key(st, r)] > 1:
        sent.add(r['handle']); print('REJ|' + st + '|' + r['handle'] + '|same brand+name+size on two pages of one store|' + r['title'])
        continue
    sent.add(r['handle'])
    name = r['clean'].replace('’', "'").replace('‘', "'")
    store = 'Afnan Egypt' if st == 'afnan' else 'Emarati Scents'
    print('ITEM|' + json.dumps([r['waiting_brand'], name, int(r['size_ml']), r['price'], 1 if r['available'] else 0, r['gender'] or '', r['handle'], store], ensure_ascii=False, separators=(',', ':')))
ex = json.load(open('extracted.json', encoding='utf-8'))
for st, recs in ex.items():
    for r in recs:
        if r['handle'] in sent:
            continue
        why = []
        if r['kind'] != 'perfume': why.append('kind:' + r['kind'])
        if not r['size_ml']: why.append('no size')
        if 'size-conflict' in r['flags']: why.append('size conflict')
        if 'brand-conflict' in r['flags']: why.append('brand conflict')
        if not r['price'] or r['price'] <= 0: why.append('no price')
        if not why and not r['brand_raw']: why.append('no brand on the page')
        print('REJ|' + st + '|' + r['handle'] + '|' + ('+'.join(why) or 'other') + '|' + r['title'][:60])
