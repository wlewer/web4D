# subtitles —— 离线双语字幕（只读数据）

由 `tools/build_subtitles.py` 生成/校对，播放器直接 fetch，不在运行时做 ASR。

## 文件命名

| 前缀 | 对应 |
|---|---|
| `4dv-<case>.zh-en.json` | 4DV demo（引擎按注入资产的 `name` 自动推导：`dance_color → 4dv-dancecolor`） |
| `gracia-<key>.zh-en.json` | Gracia 原厂 demo（`runtime/gracia/index.html` 的 `DEMO_SUBS` 映射） |

## Schema

```json
{
  "schema": 1,
  "id": "gracia-doctor",
  "source": "gracia",
  "lang": "en",
  "music": false,
  "cues": [
    { "start": 0.0, "end": 3.1, "zh": "……", "en": "……" }
  ]
}
```

- `start/end` 秒，相对音频起点（与 `audio.currentTime` / Gracia `player.currentTime` 同一时钟）。
- 音乐/无对白：`music: true`，单条 cue 覆盖时长，播放器显示「♪ 音乐（无对白）」。
- 修改后必须过 `bash verify/run_quality_gates.sh`；不要在这里放音频或模型。

## 生成

见 `docs/音频双语字幕方案-v1.0.md` §5。
