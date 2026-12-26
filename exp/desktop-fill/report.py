"""results.json·size.json 을 모아 결과 표를 Markdown 으로 낸다. 인자: <폴더> [...]"""

import collections
import json
import pathlib
import statistics
import sys

APPS = ["Electron", "Electron 33 (참고)", "WebView2", "Qt", "WPF", "WinForms"]
CASES = ["바르게", "빈칸", "한 글자 빠짐", "한 글자 더함"]
FIELDS = {"pw": "비밀번호", "id": "아이디"}


def load(folders):
    trials, urls, sizes, environment, runtimes = [], [], [], [], {}
    for folder in folders:
        for path in sorted(pathlib.Path(folder).rglob("results.json")):
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            trials += data.get("trials", [])
            urls += data.get("url", [])
            environment = environment or data["environment"]
            for row in data.get("trials", []) + data.get("url", []):
                runtimes[row["App"]] = data.get("runtime", "")
        for path in sorted(pathlib.Path(folder).rglob("size.json")):
            sizes += json.loads(path.read_text(encoding="utf-8-sig"))
    return trials, urls, sizes, environment, runtimes


def order(app):
    return APPS.index(app) if app in APPS else len(APPS)


def table(title, header, rows):
    if not rows:
        return
    print(f"\n## {title}\n")
    print("| " + " | ".join(header) + " |")
    print("|" + "---|" * len(header))
    for row in rows:
        print("| " + " | ".join(str(c).replace("|", "\\|").replace("\n", " ") for c in row) + " |")


def right(field):
    """앱의 실제 값이 기대값과 같은가."""
    return field["Actual"] == field["Expected"]


def outcome(field, verdict=None):
    """맞게 | 바른 것을 틀림 | 틀린 것을 맞음 | 모름"""
    verdict = verdict or field["Judgement"]["Verdict"]
    if verdict == "Unknown":
        return "모름"
    if (verdict == "Match") == right(field):
        return "맞게"
    return "바른 것을 틀림" if right(field) else "틀린 것을 맞음"


def timing(values):
    return f"{int(statistics.median(values))} / {max(values)}" if values else "-"


def units(value):
    """판단하는 코드가 세는 길이(UTF-16 단위)."""
    return len(value.encode("utf-16-le")) // 2


def fields_of(trials, kind, step="넣기"):
    for trial in trials:
        if trial["Kind"] == kind and trial["Measured"]:
            for field in trial["Fields"]:
                if field["Step"] == step:
                    yield trial, field


def group(pairs, key):
    groups = collections.defaultdict(list)
    for item in pairs:
        groups[key(*item)].append(item)
    return sorted(groups.items(), key=lambda g: (order(g[0][0]), g[0][1:]))


def check_tables(trials):
    for name, label in FIELDS.items():
        rows = []
        checks = [(t, f) for t, f in fields_of(trials, "check") if f["Field"] == name]
        for (app, method), items in group(checks, lambda t, f: (t["App"], t["Method"])):
            counts = collections.Counter(outcome(f) for _, f in items)
            cells = []
            for case in CASES:
                of = [f for t, f in items if t["Case"] == case]
                unknown = sum(outcome(f) == "모름" for f in of)
                cells.append(f"{sum(outcome(f) == '맞게' for f in of)}/{len(of)}" + (f" (모름 {unknown})" if unknown else ""))
            skipped = sum(t["Kind"] == "check" and not t["Measured"] and t["App"] == app and t["Method"] == method for t in trials)
            rows.append([app, method, *cells, f"{counts['맞게']}/{len(items)}", counts["바른 것을 틀림"], counts["틀린 것을 맞음"],
                         counts["모름"], sum(f["Actual"] != f["Intended"] for _, f in items), skipped,
                         timing([f["Judgement"]["Ms"] for _, f in items])])
        table(f"1. 들어갔는지 확인 — {label} 칸 (맞게 가린 수/잰 수)",
              ["앱", "방법", *CASES, "합계", "바른 것을 틀림", "틀린 것을 맞음", "모름", "실제≠넣으려던", "판정 못 함",
               "판단 ms 가운데/최대"], rows)


def rule_table(trials):
    rows = []
    checks = [(t, f) for t, f in fields_of(trials, "check")]
    for (app, method, name), items in group(checks, lambda t, f: (t["App"], t["Method"], f["Field"])):
        row = [app, method, FIELDS[name]]
        for key in ("FirstRead", "Quick", "Verdict"):
            counts = collections.Counter(outcome(f, f["Judgement"].get(key) or "Unknown") for _, f in items)
            row.append(f"{counts['바른 것을 틀림']} / {counts['틀린 것을 맞음']} / {counts['모름']}")
        rows.append(row + [len(items)])
    table("기다림에 따른 차이 (바른 것을 틀림 / 틀린 것을 맞음 / 모름)",
          ["앱", "방법", "칸", "처음 읽은 것", "0.3초 조용", "1초 조용 (판단)", "잰 수"], rows)


def event_table(trials):
    rows = []
    changed = [(t, f) for t, f in fields_of(trials, "check") if f["Intended"] != ""]
    for (app, method, name), items in group(changed, lambda t, f: (t["App"], t["Method"], f["Field"])):
        def count(event):
            return sum(any(e["Event"] == event for e in f["Judgement"]["Events"]) for _, f in items)

        last_event = [f["Judgement"]["Events"][-1]["Ms"] for _, f in items if f["Judgement"]["Events"]]
        last_change = [f["Judgement"]["Changes"][-1]["Ms"] for _, f in items if len(f["Judgement"]["Changes"]) > 1]
        barrier = [f["Judgement"]["BarrierMs"] for _, f in items if f["Judgement"].get("BarrierMs") is not None]
        rows.append([app, method, FIELDS[name], f"{count('TextChanged')}/{len(items)}", f"{count('ValueChanged')}/{len(items)}",
                     timing(last_event), f"{len(last_change)}/{len(items)}", timing(last_change), timing(barrier)])
    table("UIA 이벤트와 늦게 따라온 정도 (무언가 넣은 시행, ms 는 입력 호출이 돌아온 때부터)",
          ["앱", "방법", "칸", "글 바뀜 이벤트", "값 바뀜 이벤트", "마지막 이벤트 ms 가운데/최대", "돌아온 뒤에도 읽은 것이 바뀜",
           "마지막으로 바뀐 때 ms 가운데/최대", "Tab 울타리 ms 가운데/최대"], rows)


def restore_table(trials):
    rows = []
    restores = [(t,) for t in trials if t["Kind"] == "restore"]
    for (app,), items in group(restores, lambda t: (t["App"],)):
        done = [t["Restore"] for t, in items if t["Measured"]]
        how = collections.Counter(f"{r['Attempt']}번째 {r['How']}" for r in done)
        rows.append([app, f"{sum(r['Returned'] for r in done)}/{len(done)}",
                     f"{sum(r['TypedIntoSecond'] for r in done)}/{len(done)}",
                     sum(r["TypedIntoFirst"] for r in done), f"{sum(r['AppCameForward'] for r in done)}/{len(done)}",
                     ", ".join(f"{k} ×{v}" for k, v in sorted(how.items())), len(items) - len(done)])
    table("2. 앞 창 되돌리기", ["앱", "앞 창이 돌아옴", "친 글자가 둘째 칸에", "첫 칸에 들어감", "되돌리기 전 앱이 앞",
                          "몇 번째·방법", "판정 못 함"], rows)


def clear_table(trials):
    rows = []
    cleared = [(t, f) for t, f in fields_of(trials, "clear", "비우기")]
    for (app, method, name), items in group(cleared, lambda t, f: (t["App"], t["Method"], f["Field"])):
        counts = collections.Counter(outcome(f) for _, f in items)
        was_filled = sum(
            any(b["Step"] == "넣기" and b["Field"] == name and b["Actual"] == b["Intended"] for b in t["Fields"]) for t, _ in items)
        skipped = sum(t["Kind"] == "clear" and not t["Measured"] and t["App"] == app and t["Method"] == method for t in trials)
        how = "SetValue(\"\")" if method == "A" else "Ctrl+A, Backspace"
        rows.append([app, how, FIELDS[name], f"{sum(f['Judgement']['Verdict'] == 'Match' and right(f) for _, f in items)}/{len(items)}",
                     sum(not right(f) for _, f in items), counts["틀린 것을 맞음"], counts["바른 것을 틀림"], counts["모름"],
                     f"{was_filled}/{len(items)}", skipped, timing([f["Judgement"]["Ms"] for _, f in items])])
    table("3. 칸 비우기", ["앱", "비운 방법", "칸", "비었음으로 맞게", "앱이 안 비움", "안 빈 것을 비었음", "빈 것을 안 빔", "모름",
                       "비우기 전 값 확인", "판정 못 함", "판단 ms 가운데/최대"], rows)


def special_tables(trials):
    rows = []
    specials = [(t, f) for t, f in fields_of(trials, "special") if f["Field"] == "pw"]
    for (app, _, _), items in group(specials, lambda t, f: (t["App"], t["Case"], t["Method"])):
        for trial, field in items:
            units, points, graphemes = field["Counts"]
            mask = field["Judgement"]["Mask"]
            matches = [n for n, v in (("UTF-16", units), ("코드 포인트", points), ("보이는 글자", graphemes)) if v == mask]
            rows.append([app, trial["Case"], trial["Method"], units, points, graphemes, mask, ", ".join(matches) or "없음",
                         "예" if field["Actual"] == field["Intended"] else f"아니오 {field['Actual']!r}",
                         field["Judgement"]["Verdict"], field["Judgement"]["Ms"]])
    table("글자 수가 갈리는 값 (비밀번호 칸. 세는 수는 앱의 실제 값)",
          ["앱", "값", "방법", "UTF-16", "코드 포인트", "보이는 글자", "가림 글자", "맞는 셈", "앱이 그대로 받음", "판단", "ms"], rows)

    rows = []
    same = [(t, f) for t, f in fields_of(trials, "same") if f["Field"] == "pw"]
    for (app, method), items in group(same, lambda t, f: (t["App"], t["Method"])):
        verdicts = collections.Counter(f["Judgement"]["Verdict"] for _, f in items)
        leaks = collections.Counter(k for t, _ in items for k, v in (t["ReadBack"] or {}).items() if v.startswith("원문"))
        seen = collections.Counter(f"{k}: {v.split(' ×')[0]}" for t, _ in items for k, v in (t["ReadBack"] or {}).items())
        rows.append([app, method, f"{sum(right(f) for _, f in items)}/{len(items)}", verdicts["Match"], verdicts["Mismatch"],
                     verdicts["Unknown"], ", ".join(f"{k} ×{v}" for k, v in leaks.items()) or "없음",
                     "<br>".join(sorted(seen))])
    table("길이가 같고 한 글자만 다른 값",
          ["앱", "방법", "앱이 기대값을 받음", "판단 맞음(못 가림)", "판단 틀림", "모름", "원문이 읽힌 길", "길마다 읽힌 것"], rows)


def deviations(trials):
    rows = []
    for trial in trials:
        if trial["Kind"] == "same" or not trial["Measured"]:
            continue
        for field in trial["Fields"]:
            judgement = field["Judgement"]
            if outcome(field) == "맞게" and field["Actual"] == field["Intended"]:
                continue
            last = judgement["Changes"][-1]
            seen = f"가림 {judgement['Mask']}" if field["Field"] == "pw" else f"값 길이 {units(last['Value'] or '')}"
            rows.append([trial["App"], trial["Method"], trial["Kind"], trial["Case"], trial["Rep"], field["Step"],
                         FIELDS[field["Field"]], units(field["Expected"]), units(field["Intended"]), units(field["Actual"]), seen,
                         judgement["Verdict"], outcome(field), judgement["Ms"], judgement["Reason"]])
    print(f"\n어긋난 칸: {len(rows)}")
    table("어긋난 시행의 원자료 (판단이 틀렸거나 모름, 또는 앱이 받은 값이 넣으려던 것과 다름)",
          ["앱", "방법", "시험", "경우", "#", "단계", "칸", "기대 길이", "넣으려던 길이", "앱의 실제 길이", "본 것", "판단", "결과",
           "ms", "까닭"], rows[:150])


def misses(trials, urls):
    reasons = collections.Counter()
    for t in trials:
        if not t["Measured"]:
            reasons[(t["App"], t["Method"], t["Kind"], t["Reason"][:200])] += 1
    for t in urls:
        if not t["Measured"]:
            reasons[(t["App"], "URL", t["Case"], t["Reason"][:200])] += 1
    table("판정 못 함", ["앱", "방법", "시험", "까닭", "수"], [[*k, v] for k, v in reasons.items()])
    notes = collections.Counter()
    for t in trials:
        for note in t["Notes"]:
            notes[(t["App"], t["Method"], note[:200])] += 1
    table("비고", ["앱", "방법", "비고", "수"], [[*k, v] for k, v in notes.most_common(40)])


def url_tables(urls):
    if not urls:
        return
    rows = []
    cases = [(t,) for t in urls if t["Case"] in ("가", "나", "다")]
    fields = [(t, r) for t, in cases if t["Measured"] for r in t["Readings"]]
    for (app, case, name), items in group(fields, lambda t, r: (t["App"], t["Case"], r["Field"])):
        total = sum(t["App"] == app and t["Case"] == case for t, in cases)
        nearest = [next((a for a in r["Ancestors"] if a.get("ControlType") == "50030"), {}) for _, r in items]
        rows.append([app, case, name, f"{sum(bool(r['Url']) for _, r in items)}/{total}",
                     f"{sum(r['Url'] == r['Href'] for _, r in items)}/{total}",
                     "<br>".join(sorted({str(r["Url"]) for _, r in items})[:2]),
                     "<br>".join(sorted({str(r["Href"]) for _, r in items})[:2]),
                     "<br>".join(sorted({f"AutomationId={a.get('AutomationId')} AriaRole={a.get('AriaRole')}" for a in nearest})),
                     timing([t["Ms"] for t, _ in items]), timing([t["Attempts"] for t, _ in items])])
    table("5. 비밀번호 칸이 든 문서의 주소 (읽은 곳: 가장 가까운 Document 요소의 ValuePattern.Value)",
          ["앱", "경우", "칸", "읽힘/전체", "맞는 문서/전체", "읽은 값", "앱이 적은 location.href", "그 요소", "ms 가운데/최대",
           "조회 수"], rows)

    keys = ["AutomationId", "Name", "Value", "LegacyValue", "FullDescription", "AriaRole", "AriaProperties", "LocalizedControlType",
            "ClassName", "FrameworkId", "ValueIsReadOnly", "IsValuePatternAvailable", "IsTextPatternAvailable", "LegacyRole",
            "LegacyState", "IsKeyboardFocusable", "ProviderDescription"]
    for trial in sorted(urls, key=lambda t: (order(t["App"]), t["Case"], t["Rep"])):
        if not trial["Measured"]:
            continue
        if trial["Case"].startswith("속이기") or (trial["Case"] == "다" and trial["Rep"] == 1):
            for reading in trial["Readings"]:
                documents = [a for a in reading["Ancestors"] if a.get("ControlType") == "50030"]
                table(f"{trial['App']} {trial['Case']} '{reading['Field']}' 에서 위로 만난 Document 요소 (앱 기록 {reading['Href']})",
                      ["속성", *[f"{i + 1}번째" for i in range(len(documents))]],
                      [[k, *[d.get(k, "") for d in documents]] for k in keys])
    rows = []
    for trial in sorted(urls, key=lambda t: (order(t["App"]), t["Case"])):
        if not trial["Measured"] or not trial["Case"].startswith("속이기"):
            continue
        for reading in trial["Readings"]:
            documents = [a for a in reading["Ancestors"] if a.get("ControlType") == "50030"]
            values = [d["Value"] for d in documents if d.get("Value")]
            rows.append([trial["App"], trial["Case"], reading["Url"] or "(빈 값)", documents[0].get("Name", ""),
                         values[0] if values else "(없음)", "<br>".join(values), reading["Href"],
                         "예" if values and all(v == reading["Href"] for v in values) else "아니오"])
    table("속이기", ["앱", "경우", "읽는 방법이 받은 값", "그 요소의 Name", "값이 있는 첫 Document 의 값",
                  "위로 만난 모든 Document 의 값", "앱 기록", "모든 값이 앱 기록과 같음"], rows)
    rows = [[t["App"], t["OldUrl"], t["NewUrl"], t["NewMs"],
             "<br>".join(f"{e['ms']}ms fresh={e['fresh']} held={e['held']}" for e in sorted(t["Timeline"], key=lambda e: e["ms"]))]
            for t in sorted(urls, key=lambda t: order(t["App"])) if t["Case"] == "옮겨 간 직후" and t["Measured"]]
    table("가에서 나로 옮겨 간 직후 (fresh 는 칸을 다시 찾아 읽은 것, held 는 옮기기 전에 잡은 요소)",
          ["앱", "옛 주소", "새 주소", "새 주소가 읽힌 ms", "바뀐 순서"], rows)


def main():
    trials, urls, sizes, environment, runtimes = load(sys.argv[1:])
    print("# desktop-fill 확인 시험\n")
    for line in environment:
        print("- " + line)
    for app, runtime in sorted(runtimes.items(), key=lambda r: order(r[0])):
        print(f"- {app}: {runtime}")
    check_tables(trials)
    restore_table(trials)
    clear_table(trials)
    table("4. 값 넣기 도구 exe 크기 (win-x64 한 파일)", ["묶음", "옵션", "바이트", "MB", "--self-check"],
          [[s["name"], s["options"], s["bytes"], round(s["bytes"] / 1048576, 2), s["selfCheck"]] for s in sizes])
    url_tables(urls)
    special_tables(trials)
    rule_table(trials)
    event_table(trials)
    if trials:
        deviations(trials)
    misses(trials, urls)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
