#!/usr/bin/env python
"""离线生成中英双语字幕（faster-whisper + 可选翻译表）。

为什么离线：4DGS 片段是预录内容，离线可做到「首帧即有全量字幕、可人工校对、断网可用」；
在线流式 ASR 只适合实时麦克风（浏览器 Web Speech API 不能处理媒体文件，
流式 Whisper 也要 0.5–2s 延迟且错字不可控）。

用法：
  # 1) 转写（首次会自动下载 small 模型；国内设 HF_ENDPOINT=https://hf-mirror.com）
  python tools/build_subtitles.py --audio path/to/audio.wav --id gracia-doctor --out frontend/public/subtitles
  # 2) 打开生成的 .json，把缺失的一侧填上；或提供翻译表：
  python tools/build_subtitles.py ... --translations trans.json
  #    trans.json: {"So now ...": "接下来……", ...}（键=源语言整句）
  # 3) 音乐/无对白音频：
  python tools/build_subtitles.py --music 60.7 --id gracia-fashion --out ...

输出 schema：
  {"schema":1,"id","source","lang":"en|zh|-","music":false,
   "cues":[{"start":0,"end":3.4,"zh":"…","en":"…","music":false}]}
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def split_en(segments, max_dur=6.0, max_chars=76):
    """把 Whisper 的粗时间戳段落按词边界切成 1 行字幕（仅英文；中文按原段）。"""
    cues = []
    for s in segments:
        words = s.get("words") or []
        if not words:
            cues.append({"start": s["start"], "end": s["end"], "en": s["text"].strip()})
            continue
        buf, t0 = [], words[0]["s"]
        for w in words:
            text = "".join(x["w"] for x in buf) + w["w"]
            if buf and (w["e"] - t0 > max_dur or len(text) > max_chars):
                cues.append({"start": round(t0, 2), "end": round(buf[-1]["e"], 2), "en": "".join(x["w"] for x in buf).strip()})
                buf, t0 = [], w["s"]
            buf.append(w)
        if buf:
            cues.append({"start": round(t0, 2), "end": round(buf[-1]["e"], 2), "en": "".join(x["w"] for x in buf).strip()})
    return cues


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio")
    ap.add_argument("--id", required=True)
    ap.add_argument("--out", default="frontend/public/subtitles")
    ap.add_argument("--model", default="small")
    ap.add_argument("--lang", default="auto", help="auto/en/zh")
    ap.add_argument("--source", default="", help="4dv|gracia（仅标注来源）")
    ap.add_argument("--translations", help="JSON：源语言整句 → 目标语言（优先于 MT）")
    ap.add_argument("--mt", choices=["none", "argos"], default="none",
                    help="离线机器翻译：argos（需先安装 en↔zh 包；输出仍需校对）")
    ap.add_argument("--music", type=float, help="无对白音乐：给定时长秒数，直接生成音乐提示")
    ap.add_argument("--max-dur", type=float, default=6.0)
    a = ap.parse_args()

    out_dir = Path(a.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    if a.music:
        data = {
            "schema": 1, "id": a.id, "source": a.source or "-", "lang": "-", "music": True,
            "cues": [{"start": 0.0, "end": round(a.music, 2), "music": True}],
        }
        (out_dir / f"{a.id}.zh-en.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"[subs] music cue -> {out_dir / (a.id + '.zh-en.json')}")
        return 0

    if not a.audio:
        ap.error("--audio 或 --music 必填")
    try:
        from faster_whisper import WhisperModel
    except ModuleNotFoundError:
        print("缺少 faster-whisper：.venv/Scripts/python.exe -m pip install faster-whisper 'av==13.1.0'")
        return 2

    model = WhisperModel(a.model, device="cpu", compute_type="int8")
    kwargs = {"vad_filter": True, "word_timestamps": True, "beam_size": 5, "condition_on_previous_text": False}
    if a.lang != "auto":
        kwargs["language"] = a.lang
    segs, info = model.transcribe(a.audio, **kwargs)
    raw = [{"start": s.start, "end": s.end, "text": s.text.strip(),
            "words": [{"w": w.word, "s": w.start, "e": w.end} for w in (s.words or [])]} for s in segs]

    src_lang = info.language
    if src_lang.startswith("zh"):
        cues = [{"start": round(s["start"], 2), "end": round(s["end"], 2), "zh": s["text"]} for s in raw]
        src_key, dst_key = "zh", "en"
    else:
        cues = split_en(raw, a.max_dur)
        src_key, dst_key = "en", "zh"

    trans = {}
    if a.translations:
        trans = json.loads(Path(a.translations).read_text(encoding="utf-8"))
    mt = None
    if a.mt == "argos":
        # 直接对短 cue 调 Argos 的底层翻译，绕过它默认的 Stanza/MiniSBD 句子切分
        # （那一步要联网下载模型，本机 HF 直连会卡住；字幕本身已按句切好）。
        try:
            import ctranslate2
            from argostranslate import package as argos_pkg
            from argostranslate.translate import apply_packaged_translation
            from argostranslate.sbd import ISentenceBoundaryDetectionModel
            target = "zh" if src_lang != "zh" else "en"
            pkgs = argos_pkg.get_installed_packages()
            pkg = next((x for x in pkgs if x.from_code == src_lang and x.to_code == target), None)
            if pkg is None:
                print(f"[subs] 缺少 Argos 包 {src_lang}->{target}；安装："
                      "python -c \"import argostranslate.package as p; p.update_package_index(); "
                      "p.install_from_path(next(x for x in p.get_available_packages() "
                      f"if (x.from_code,x.to_code)==('{src_lang}','{target}')).download())\"")
                return 2
            translator = ctranslate2.Translator(str(pkg.package_path / "model"), device="cpu", compute_type="int8")

            class _OneSentence(ISentenceBoundaryDetectionModel):
                def split_sentences(self, text):
                    return [text]

            sent = _OneSentence()

            def _mt(text: str) -> str:
                return apply_packaged_translation(pkg, text, translator, sent, 1)[0].value

            mt = _mt
        except Exception as e:  # noqa: BLE001
            print(f"[subs] Argos 不可用：{e}")
            return 2
    missing = 0
    for c in cues:
        src = c.get(src_key, "")
        if src in trans:
            c[dst_key] = trans[src]
        elif mt is not None:
            c[dst_key] = mt(src)
        else:
            c[dst_key] = ""
            missing += 1

    data = {"schema": 1, "id": a.id, "source": a.source or "-", "lang": src_lang,
            "music": False, "mt": a.mt if a.mt != "none" else None, "cues": cues}
    path = out_dir / f"{a.id}.zh-en.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[subs] {len(cues)} cues -> {path}  （待翻译 {missing} 条）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
