# -*- coding: utf-8 -*-
"""把 Gracia 官方 demo 页改成本地 SDK 镜像（只改资源地址，不动业务逻辑）。"""
import os

ROOT = r'D:/HBuilderProjects/web4D/gracia-local'
src = open(ROOT + '/playcanvas.orig.html', encoding='utf-8').read()

REPL = [
    ('https://cdn.jsdelivr.net/npm/playcanvas@2.17.0/build/playcanvas.mjs', '/pc/playcanvas.mjs'),
    ('https://cdn.jsdelivr.net/npm/playcanvas@2.17.0/scripts/esm/shadow-catcher.mjs', '/pc/shadow-catcher.mjs'),
    ('https://cdn.jsdelivr.net/npm/playcanvas@2.17.0/scripts/esm/camera-controls.mjs', '/pc/camera-controls.mjs'),
    ('/dist/GraciaAIO.58cc9881d8958af5.js', '/dist/GraciaAIO.js'),
    ('/dist/GraciaWebCore.d7e1a2f245f7392c.js', '/dist/GraciaWebCore.js'),
    ('const DEMO_DOMAIN = \'\';', 'const DEMO_DOMAIN = \'\';'),
    ("const MARKET = 'https://market.gracia.ai';", "const MARKET = '';"),
    ("const defaultSky = 'Street Dome';", "const defaultSky = 'None';"),
]
for a, b in REPL:
    if a not in src and a != b:
        print('[warn] not found:', a[:80])
    src = src.replace(a, b)

src = src.replace('<title>Gracia PlayCanvas</title>',
                  '<title>Gracia 4DGS (web4D 本地 SDK 镜像)</title>')
open(ROOT + '/index.html', 'w', encoding='utf-8').write(src)
print('wrote index.html', len(src), 'bytes')
