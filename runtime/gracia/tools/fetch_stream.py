# -*- coding: utf-8 -*-
"""把 Gracia Fashion demo 的整套 .mint 流（header + 16 chunks + 音频）镜像到本地。"""
import os
import ssl
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = r'D:/HBuilderProjects/web4D/gracia-local'
ID = 'ff1425ae-9432-45fb-b6d2-97b8138efd34'
TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE3NzMyMjg4OTcsImV4cCI6MTg5NDM2MTY0MH0.U9kEeoph8JFV9zZ9ht7F7NAFpaLRIKRuMyFAYR9xqsw'
BASE = f'https://market.gracia.ai/api/v1/streaming/content/{ID}'
OUT = os.path.join(ROOT, 'stream', ID)
os.makedirs(os.path.join(OUT, 'chunks'), exist_ok=True)
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
H = {'X-VIEW-TOKEN': TOKEN, 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://demo.gracia.ai/'}


def get(url, headers=None, timeout=180):
    r = urllib.request.Request(url, headers=headers or H)
    with urllib.request.urlopen(r, timeout=timeout, context=CTX) as f:
        return f.read()


def save(name, data):
    p = os.path.join(OUT, name)
    with open(p, 'wb') as f:
        f.write(data)
    return name, len(data)


# 1. metadata（把音频链接改成本地）
meta = json.loads(get(BASE))
audio_url = meta.get('audioFileLink')
meta['audioFileLink'] = f'/stream/{ID}/audio.wav'
save('metadata.json', json.dumps(meta, ensure_ascii=False).encode('utf-8'))
print('metadata:', meta['metadata']['name'][:70])

# 2. header
save('header.json', get(BASE + '/header'))
print('header: ok')

# 3. audio
if audio_url:
    try:
        print('audio:', save('audio.wav', get(audio_url, {'User-Agent': 'Mozilla/5.0'})))
    except Exception as e:
        print('audio ERR', e)

# 4. chunks
urls = json.load(open(r'D:/HBuilderProjects/web4D/verify/gracia_chunk_urls.json', encoding='utf-8'))


def dl(pair):
    i, u = pair
    dest = os.path.join(OUT, 'chunks', f'{i}.bin')
    if os.path.exists(dest) and os.path.getsize(dest) > 1000000:
        return i, os.path.getsize(dest), 'cached'
    try:
        data = get(u, {'User-Agent': 'Mozilla/5.0'}, 240)
        with open(dest, 'wb') as f:
            f.write(data)
        return i, len(data), 'ok'
    except Exception as e:
        return i, 0, 'ERR ' + str(e)[:100]


with ThreadPoolExecutor(max_workers=6) as ex:
    for i, size, st in sorted(ex.map(dl, [(int(k), v) for k, v in urls.items()])):
        print(f'  chunk {i:>2}: {size:>10} {st}')

total = sum(os.path.getsize(os.path.join(dp, f))
            for dp, _, fs in os.walk(ROOT) for f in fs)
print(f'done. gracia-local total = {total / 1024 / 1024:.1f} MiB')
