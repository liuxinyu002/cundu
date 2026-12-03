#!/usr/bin/env python3
"""validate_import.py — 藏书册导入 JSON 自校验

契约校验（硬门禁，与 App 端 import_user_doc 同口径）+ 格式体检。
  硬门禁：必填/长度/枚举/分阕边界/注疏锚定/释义 2–48 字/正文残留脚注编号/系列与序号/
         结构标记（headings 段索引、emphases 锚定、正文无残留 ** 标记）
  仅提示：≤10 字段占比、重复短行、逗号后的数字、最长段、首尾段预览

  python3 validate_import.py <json 路径>
"""
import json
import re
import sys
from collections import Counter

MAX_DOC_CHARS, MAX_TITLE, MAX_AUTHOR = 200_000, 200, 100
CATEGORIES = {"poem", "prose", "story"}
# 与 clean_source.py 同口径：句末标点后、或段末的高置信脚注编号
FOOT_MARK = re.compile(
    r"(?<=[。！？；])[0-9]{1,2}[a-z]?(?=[\u4e00-\u9fa5A-Za-z“（])|(?<=[。！？；])[0-9]{1,2}[a-z]?$"
)
FOOT_MAYBE = re.compile(r"(?<=[，、])[0-9]{1,2}[a-z]?(?=[\u4e00-\u9fa5A-Za-z“（])")
UNIT = set("年月日时分秒万亿千百十数个岁次天人元米倍度层条期号页节世克斤升点周％%")


def fail(msg):
    print(f"✗ {msg}")
    sys.exit(1)


def marks_in(text):
    hits = []
    for m in FOOT_MARK.finditer(text):
        nxt = text[m.end():m.end() + 1]
        if nxt and nxt in UNIT:
            continue
        hits.append(m.group(0))
    return hits


def main(path):
    doc = json.load(open(path, encoding="utf-8"))
    title = str(doc.get("title") or "").strip()
    author = str(doc.get("author") or "").strip()
    if not title:
        fail("缺少必填项：title")
    if len(title) > MAX_TITLE:
        fail(f"标题过长（{len(title)} > {MAX_TITLE}）")
    if not author:
        fail("缺少必填项：author")
    if len(author) > MAX_AUTHOR:
        fail(f"作者过长（{len(author)} > {MAX_AUTHOR}）")
    paras = doc.get("paragraphs") or []
    if not paras:
        fail("缺少必填项：paragraphs")
    paras = [str(p).strip() for p in paras]
    if any(not p for p in paras):
        fail("正文存在空段落")
    chars = sum(len("".join(p.split())) for p in paras)
    if chars > MAX_DOC_CHARS:
        fail(f"内容过长（{chars}）")
    cat = (doc.get("category") or "prose").strip() or "prose"
    if cat not in CATEGORIES:
        fail(f"category 非法：{cat}")
    series = doc.get("series")
    if series is not None:
        if not isinstance(series, str):
            fail(f"series 需为字符串：{series!r}")
        series = series.strip()
        if len(series) > MAX_TITLE:
            fail(f"系列名过长（{len(series)} > {MAX_TITLE}）")
    sort_key = doc.get("sort_key")
    if sort_key is not None and (not isinstance(sort_key, int) or isinstance(sort_key, bool)):
        fail(f"sort_key 需为整数：{sort_key!r}")
    for b in doc.get("stanza_breaks") or []:
        if b < 0 or b >= len(paras) - 1:
            fail(f"stanza_breaks 索引 ({b}) 超出有效段落边界")

    # 结构标记（change add-text-marks）：小标题段索引合法 + 强调锚定命中
    for i, idx in enumerate(doc.get("headings") or [], 1):
        if not isinstance(idx, int) or isinstance(idx, bool) or not 0 <= idx < len(paras):
            fail(f"第 {i} 个小标题段索引 ({idx!r}) 越界（0..{len(paras) - 1}）")
    for i, em in enumerate(doc.get("emphases") or [], 1):
        if not isinstance(em, dict):
            fail(f"第 {i} 条强调需为对象：{em!r}")
        term = str(em.get("term") or "")
        occ = em.get("occurrence", 1)
        if not term.strip():
            fail(f"第 {i} 条强调 term 为空")
        if not isinstance(occ, int) or isinstance(occ, bool) or occ < 1:
            fail(f"第 {i} 条「{term}」occurrence 需为正整数")
        idx = em.get("paragraph_index")
        if not isinstance(idx, int) or isinstance(idx, bool) or not 0 <= idx < len(paras):
            fail(f"第 {i} 条「{term}」paragraph_index ({idx!r}) 越界或缺失")
        n = paras[idx].count(term)
        if n < occ:
            fail(f"第 {i} 条「{term}」在段 {idx} 中仅出现 {n} 次，无法锚定第 {occ} 次")

    sub, pre = (doc.get("subtitle") or ""), (doc.get("preface") or "")
    for i, ann in enumerate(doc.get("annotations") or [], 1):
        term, expl = ann.get("term") or "", ann.get("explanation") or ""
        occ = ann.get("occurrence", 1)
        if not 2 <= len(expl) <= 48:
            fail(f"第 {i} 条「{term}」释义 {len(expl)} 字，需 2–48 字")
        if not term.strip():
            fail(f"第 {i} 条注疏 term 为空")
        if not isinstance(occ, int) or occ < 1:
            fail(f"第 {i} 条「{term}」occurrence 需为正整数")
        target = ann.get("target", "body")
        if target == "title":
            src = f"{title} {sub}"
        elif target == "preface":
            src = pre
        elif target == "body":
            idx = ann.get("paragraph_index")
            if not isinstance(idx, int) or not 0 <= idx < len(paras):
                fail(f"第 {i} 条「{term}」paragraph_index ({idx}) 越界或缺失")
            src = paras[idx]
        else:
            fail(f"第 {i} 条 target 非法：{target}")
        n = src.count(term)
        if n < occ:
            fail(f"第 {i} 条「{term}」在 {target} 中仅出现 {n} 次，无法锚定第 {occ} 次")

    # ---- 格式体检 ----
    bad = [(i, marks_in(p)) for i, p in enumerate(paras) if marks_in(p)]
    if bad:
        i, m = bad[0]
        fail(f"正文残留脚注编号 {len(bad)} 处（如段[{i}]「…{m[0]}…」）——回第 2 步清洗")

    leftover = [i for i, p in enumerate(paras) if "**" in p]
    if leftover:
        fail(
            f"正文残留 ** 强调标记 {len(leftover)} 段（如段[{leftover[0]}]）"
            "——回 §4.2 剥除标记并记入 emphases"
        )

    notes = []
    if cat != "poem":
        short = [(i, p) for i, p in enumerate(paras) if len(p) <= 10]
        if short:
            ratio = len(short) / len(paras)
            tag = "⚠ 过高，疑似未清的标题/图注" if ratio > 0.15 else "可接受"
            notes.append(
                f"≤10 字段 {len(short)} 段（{ratio:.0%}，{tag}）："
                + " / ".join(f"[{i}]{p}" for i, p in short[:8])
            )
    maybe = [(i, FOOT_MAYBE.search(p).group(0)) for i, p in enumerate(paras) if FOOT_MAYBE.search(p)]
    if maybe:
        notes.append(
            f"逗号/顿号后的数字 {len(maybe)} 处（脚注编号还是数量？逐条确认）："
            + " / ".join(f"[{i}]{m}" for i, m in maybe[:8])
        )
    dup = Counter(p for p in paras if len(p) <= 15)
    repeats = [p for p, n in dup.items() if n >= 3]
    if repeats:
        notes.append("重复 ≥3 次短行（疑似页眉/水印）：" + " / ".join(repeats[:5]))
    longest = max(paras, key=len)
    notes.append(f"最长段 {len(longest)} 字（首 {min(20, len(longest))} 字：{longest[:20]}）")
    notes.append(f"首段：{paras[0][:40]}｜尾段：{paras[-1][:40]}")

    print(
        f"✓ 契约通过：{len(paras)} 段 / {chars} 字 / {len(doc.get('annotations') or [])} 条注疏"
        f" / {len(doc.get('headings') or [])} 段小标题 / {len(doc.get('emphases') or [])} 处强调"
    )
    for n in notes:
        print(f"⚠ 体检：{n}")


if __name__ == "__main__":
    main(sys.argv[1])
