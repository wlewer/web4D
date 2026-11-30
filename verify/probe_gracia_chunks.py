# -*- coding: utf-8 -*-
"""探测 Gracia mint 分片的实际范围（chunks 接口有批量上限）。"""
import json
import ssl
import urllib.request
from concurrent.futures import ThreadPoolExecutor

TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE3NzMyMjg4OTcsImV4cCI6MTg5NDM2MTY0MH0.U9kEeoph8JFV9zZ9ht7F7NAFpaLRIKRuMyFAYR9xqsw'
ID = 'ff1425ae-9432-45fb-b6d2-97b8138efd34'
BASE = f'https://market.gracia.ai/api/v1/streaming/content/{ID}'
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
H = {'X-VIEW-TOKEN': TOKEN, 'User-Agent': 'Mozilla/5.0'}


def get(url, headers=H, timeout=40):
    r = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(r, timeout=timeout, context=CTX) as f:
        return f.status, f.read(), dict(f.headers)


urls = {}
for start in range(0, 60, 8):
    idx = ','.join(str(i) for i in range(start, start + 8))
    try:
        st, body, _ = get(f'{BASE}/chunks?indexes={idx}')
        arr = json.loads(body)
        for j, u in enumerate(arr):
            urls[start + j] = u
        print(f'indexes {start}-{start+7}: {st} -> {len(arr)} urls')
    except Exception as e:
        print(f'indexes {start}-{start+7}: ERR {e}')

print('total urls:', len(urls))


def chk(pair):
    i, u = pair
    try:
        st, _, hd = get(u, {'Range': 'bytes=0-0', 'User-Agent': 'Mozilla/5.0'}, 30)
        return i, st, hd.get('Content-Range', '')
    except Exception as e:
        return i, 'ERR', str(e)[:80]


with ThreadPoolExecutor(max_workers=10) as ex:
    res = sorted(ex.map(chk, sorted(urls.items())))
for i, st, cr in res:
    print(i, st, cr)

valid = [i for i, st, cr in res if st in (200, 206)]
print('VALID RANGE:', min(valid) if valid else None, '-', max(valid) if valid else None,
      'count=', len(valid))
json.dump({str(i): u for i, u in urls.items() if i in valid},
          open(r'D:/HBuilderProjects/web4D/verify/fixtures/gracia_chunk_urls.json', 'w'), indent=1)
