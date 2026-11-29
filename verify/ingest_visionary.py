"""把 Visionary 官方资产接入作品墙：拷 ONNX + 登记 assets.json（海报由探针另拍）。

用法：
  python verify/ingest_visionary.py --slug standup --src verify/tmp/visionary-assets/standup.onnx \
      --label "Standup（D-NeRF）" --kind 4dgs --duration 10 --points "400 万缓冲"
之后拍海报：
  NODE_PATH=<playwright> node verify/probe-vis-poster.cjs standup
"""
import argparse
import json
import shutil
from pathlib import Path

PUB = Path('4dgs-viewer/public/models/visionary')
MANIFEST = PUB / 'assets.json'


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--slug', required=True)
    ap.add_argument('--src', required=True)
    ap.add_argument('--label', required=True)
    ap.add_argument('--kind', default='4dgs', choices=['4dgs', 'avatar'])
    ap.add_argument('--duration', type=float, default=10.0)
    ap.add_argument('--points', default='400 万缓冲')
    ap.add_argument('--source', default='Visionary 官方 ONNX')
    a = ap.parse_args()

    PUB.mkdir(parents=True, exist_ok=True)
    dst = PUB / f'{a.slug}.onnx'
    shutil.copyfile(a.src, dst)
    d = json.loads(MANIFEST.read_text(encoding='utf-8')) if MANIFEST.exists() else {'items': []}
    items = [x for x in d.get('items', []) if x.get('slug') != a.slug]
    items.append({
        'slug': a.slug, 'label': a.label, 'kind': a.kind,
        'duration': a.duration, 'points': a.points, 'source': a.source,
    })
    d['items'] = items
    MANIFEST.write_text(json.dumps(d, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'ingested {a.slug} -> {dst} ({dst.stat().st_size/1048576:.1f} MB); '
          f'poster: public/models/visionary/{a.slug}.png; now run probe-vis-poster.cjs {a.slug}')


if __name__ == '__main__':
    main()
