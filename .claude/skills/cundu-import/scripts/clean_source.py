#!/usr/bin/env python3
"""cundu_clean.py — 藏书册导入的「源格式机械清洗」

只做**高置信**噪声清理（分隔线、脚注块区、正文内脚注编号、字符残留、可选硬折行合并）；
短行、目录候选、逗号后的数字一律**只报告不删除**，由 agent 判断后通过 --drop 指定。

  python3 clean_source.py src.txt --report
  python3 clean_source.py src.txt --out clean.txt --drop 11-124,2131-2205 [--merge-wrap]
  python3 clean_source.py src.txt --out clean.txt --drop-index   # 删全部目录候选（先看报告确认不是正文表格）

输出（--report）:
  块统计 / 各类删除样本 / ≤10 字短行 / 目录候选及其样本 / 逗号后数字 / 最长段 / 首尾段预览
"""
import argparse
import re
import sys

SEP = re.compile(r"^[\s*—\-=_~·]{3,}$")            # 分隔线 * * * / ————
FOOT_BLOCK = re.compile(r"^\d+[a-z]?[．.、]\s")      # 脚注条目 1． 说明 / 1a. note
# 高置信脚注编号：句末标点后紧跟 1–2 位数字（可带字母）再接汉字/字母/引号，或该数字正好在段末
FOOT_MARK = re.compile(
    r"(?<=[。！？；])[0-9]{1,2}[a-z]?(?=[\u4e00-\u9fa5A-Za-z“（])|(?<=[。！？；])[0-9]{1,2}[a-z]?$"
)
# 低置信：逗号/顿号后的数字（可能是脚注编号，也可能是正文数量）→ 只报告
FOOT_MAYBE = re.compile(r"(?<=[，、])[0-9]{1,2}[a-z]?(?=[\u4e00-\u9fa5A-Za-z“（])")
PAGE = re.compile(r"^\s*[-—]?\s*\d{1,4}\s*[-—]?\s*$")
# 数字后紧跟这些字时是数量/单位，不是脚注编号
UNIT = set("年月日时分秒万亿千百十数个岁次天人元米倍度层条期号页节世克斤升点周％%")
END_PUNCT = "。！？；：）」』”…"
SENT_END = tuple("。！？；：")

DELETE_SAMPLES = 3


def split_blocks(text):
    return [b.strip() for b in re.split(r"\n{2,}", text.replace("\r\n", "\n")) if b.strip()]


def index_runs(blocks, max_len=20, min_run=8):
    """疑似目录/索引：连续 ≥min_run 个 ≤max_len 字且不含句末标点的块（正文表格也会命中，需人工判断）
    blocks 为 (原序号, 文本) 列表，返回原序号区间。"""
    runs, cur = [], []
    for orig, b in blocks:
        if len(b) <= max_len and not b.endswith(SENT_END):
            cur.append(orig)
        else:
            if len(cur) >= min_run:
                runs.append((cur[0], cur[-1]))
            cur = []
    if len(cur) >= min_run:
        runs.append((cur[0], cur[-1]))
    return runs


def merge_wrap(block):
    """硬折行合并：行尾无终止标点则与下一行拼回一段（诗词不要开）"""
    out = []
    for line in block.split("\n"):
        line = line.strip()
        if not line:
            continue
        if out and not out[-1].endswith(tuple(END_PUNCT)) and not re.match(r"^(Q|A)[．.]", line):
            out[-1] += line
        else:
            out.append(line)
    return "\n".join(out)


def strip_marks(block):
    """删高置信脚注编号，返回 (新文本, 删除清单)"""
    kept, removed, pos = [], [], 0
    for m in FOOT_MARK.finditer(block):
        nxt = block[m.end():m.end() + 1]
        if nxt and nxt in UNIT:          # 「。20世纪初」「。2分钟后」是数量，不是脚注
            continue
        kept.append(block[pos:m.start()])
        pos = m.end()
        removed.append(m.group(0))
    kept.append(block[pos:])
    return "".join(kept), removed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--out")
    ap.add_argument("--drop", default="", help="人工判定要删的块序号，如 3,7-12")
    ap.add_argument("--drop-index", action="store_true", help="删除全部目录候选（确认不是正文表格再用）")
    ap.add_argument("--merge-wrap", action="store_true", help="合并硬折行（诗词禁用）")
    a = ap.parse_args()

    blocks = split_blocks(open(a.src, encoding="utf-8", errors="replace").read())
    drop = set()
    for part in filter(None, a.drop.split(",")):
        lo, _, hi = part.partition("-")
        drop.update(range(int(lo), int(hi or lo) + 1))

    stats = {"分隔线": 0, "脚注块": 0, "页码": 0, "手动删除": 0}
    samples = {}
    kept, short, maybe = [], [], []   # kept: [(原块序号, 文本)]
    marks_removed = 0

    def note(kind, block):
        stats[kind] = stats.get(kind, 0) + 1
        samples.setdefault(kind, [])
        if len(samples[kind]) < DELETE_SAMPLES:
            samples[kind].append(block[:40])

    in_foot_zone = False
    for i, b in enumerate(blocks):
        if SEP.match(b):
            note("分隔线", b)
            in_foot_zone = True              # 分隔线之后是脚注区
            continue
        if in_foot_zone and FOOT_BLOCK.match(b):
            note("脚注块", b)
            continue
        if PAGE.match(b):
            note("页码", b)
            in_foot_zone = False
            continue
        if i in drop:
            note("手动删除", b)
            in_foot_zone = False
            continue
        in_foot_zone = False

        b = b.replace("\u3000", " ").replace("\ufeff", "").replace("\u00a0", " ")
        for m in FOOT_MAYBE.finditer(b):
            s = max(0, m.start() - 10)
            maybe.append((i, b[s:m.end() + 10]))
        b, removed = strip_marks(b)
        marks_removed += len(removed)
        b = re.sub(r"[ \t]{2,}", " ", b).strip()
        if a.merge_wrap:
            b = merge_wrap(b)
        if not b:
            continue
        kept.append((i, b))
        if len(b) <= 10:
            short.append((i, b))

    runs = index_runs(kept)
    if a.drop_index and runs:
        gone = {i for lo, hi in runs for i in range(lo, hi + 1)}
        kept = [(i, b) for i, b in kept if i not in gone]
        stats["目录候选"] = len(gone)

    if a.report:
        print(f"块数 {len(blocks)} → 保留 {len(kept)}")
        for k, v in stats.items():
            print(f"  {k}: {v}" + (f"  样本={samples.get(k, [])}" if k in samples else ""))
        print(f"  高置信脚注编号已删 {marks_removed} 处")
        print(f"≤10 字短行 {len(short)} 条（小标题/图注/漫画台词？逐条判断，非诗体才删）：")
        for i, s in short[:40]:
            print(f"  [{i}] {s}")
        if len(short) > 40:
            print(f"  … 其余 {len(short) - 40} 条省略")
        print(f"目录/索引候选 {len(runs)} 段：{[f'{lo}-{hi}' for lo, hi in runs]}")
        by_idx = dict(kept)
        for lo, hi in runs:
            samples = [by_idx[i][:18] for i in range(lo, min(hi + 1, lo + 3)) if i in by_idx]
            print(f"  {lo}-{hi} 样本: {samples}")
        print("  ↑ 若样本是正文表格/列表就不要删；确认是目录再用 --drop / --drop-index")
        print(f"逗号/顿号后的数字 {len(maybe)} 处（脚注编号还是正文数量？逐条判断）：")
        for i, ctx in maybe[:20]:
            print(f"  块[{i}] …{ctx}…")
        texts = [b for _, b in kept]
        longest = max(texts, key=len)
        print(f"最长段 {len(longest)} 字；首段：{texts[0][:40]}；尾段：{texts[-1][:40]}")

    if a.out:
        open(a.out, "w", encoding="utf-8").write("\n\n".join(b for _, b in kept) + "\n")
        print(f"已写出 {a.out}（{len(kept)} 块）", file=sys.stderr)


if __name__ == "__main__":
    main()
