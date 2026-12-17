"""서버 없이 열리는 공개용 페이지를 docs 폴더에 만든다. 인증키는 들어가지 않는다.
실행: python build_static.py   (실행한 날까지의 최근 1년 거래가 저장된다)
"""
import json
import re
import shutil
from datetime import date, timedelta

import server as S

OUT = S.ROOT / "docs"


def save(name, data, lines=False):
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    text = "[" + ",\n".join(map(dump, data)) + "]" if lines else dump(data)
    (OUT / "data" / f"{name}.json").write_text(text, encoding="utf-8")


def slim(pos):
    return pos and {**pos, "lat": round(pos["lat"], 6), "lon": round(pos["lon"], 6)}


def main():
    today = date.today()
    start = (today.replace(day=1) - timedelta(days=335)).replace(day=1)
    deals = S.load(["sale", "rent"], start, today)
    deals.sort(key=lambda d: d["date"], reverse=True)

    (OUT / "data").mkdir(parents=True, exist_ok=True)
    index, apts = {}, []
    for d in deals:
        if d["seq"] in index:
            continue
        index[d["seq"]] = len(apts)
        pos = S.locate(d["apt"], d["dong"], d["road"], d["jibun"])
        infra = [{"name": n, "limit": lim, **S.nearest(pos, rows, lim, 5)} for n, rows, lim in S.INFRA] if pos else []
        apts.append({"apt": {k: d[k] for k in ("seq", "apt", "dong", "jibun", "road", "built")}, "pos": slim(pos),
                     "kapt": S.kapt(d["apt"], d["dong"]), "infra": infra})
    kinds = ["sale", "jeonse", "wolse"]
    save("deals", [[index[d["seq"]], kinds.index(d["kind"]), d["price"], d["monthly"], d["area"], d["floor"], d["date"], d["contract"]]
                   for d in deals], lines=True)
    save("apts", {"from": start.isoformat(), "items": apts})
    large = sorted({s["l"] for s in S.STORES["items"]})
    small = sorted({s["s"] for s in S.STORES["items"]})
    save("shops", {"asof": S.STORES["asof"], "large": large, "small": small, "keys": [n for n, _ in S.KEY_TYPES], "items": [
        [s["n"], large.index(s["l"]), small.index(s["s"]), s["road"], round(s["lat"], 6), round(s["lon"], 6),
         [i for i, (_, test) in enumerate(S.KEY_TYPES) if test(s)]] for s in S.STORES["items"]]})
    places, seen = [], set()
    for o in S.OSM["items"]:
        t, name = o["t"], o["t"].get("name", "")
        kind = ("bus" if t.get("highway") == "bus_stop" else "school" if t.get("amenity") in ("school", "university", "kindergarten")
                else "park" if t.get("leisure") == "park" else "home" if t.get("landuse") == "residential"
                else "public" if t.get("amenity") in ("library", "townhall", "hospital", "police", "post_office") or t.get("railway") == "station" else "")
        if kind and name and (kind, name, round(o["lat"], 3)) not in seen:
            seen.add((kind, name, round(o["lat"], 3)))
            places.append([kind, name, round(o["lat"], 6), round(o["lon"], 6)])
    save("places", places, lines=True)
    save("office", S.office(None))

    html = (S.ROOT / "index.html").read_text(encoding="utf-8")
    html = html.replace('<html lang="ko">', f'<html lang="ko" data-asof="{today}">')
    html = html.replace("<title>세종시 아파트 TOP10</title>", '<title>세종시 아파트 TOP10</title>\n<meta name="claude:search" content="세종시 아파트 매매, 전세, 월세 실거래가 TOP10 대시보드. 기간을 고르고 아파트를 누르면 위치, 가격 추이, 생활 인프라, 주변 상권이 나온다. 부동산 시세 순위표.">')
    html = re.sub(r"<script>\n// index.html을 직접.*?</script>", '<script src="static.js"></script>\n<script src="app.js"></script>', html, flags=re.S)
    html = html.replace("국토교통부 실거래가로 보는 매매·전세·월세 순위", f"국토교통부 실거래가로 보는 매매·전세·월세 순위, {today:%Y.%m.%d} 기준 자료")
    (OUT / "index.html").write_text(html, encoding="utf-8")
    css = (S.ROOT / "style.css").read_text(encoding="utf-8")
    light = re.search(r":root\{color-scheme:light dark;(.*?)\}", css)[1]
    dark = re.search(r"prefers-color-scheme:dark\)\{:root\{(.*?)\}", css)[1]
    css += (f"\n:root[data-theme=light]{{color-scheme:light;{light}}}\n:root[data-theme=dark]{{color-scheme:dark;{dark}}}\n"
            "#map{background:#f3f0e9}\n.place-label{font-size:11px;font-weight:600;text-align:center;white-space:nowrap;text-shadow:0 0 3px #fff,0 0 3px #fff,0 0 3px #fff}\n")
    (OUT / "style.css").write_text(css, encoding="utf-8")
    for name in ("app.js", "static.js"):
        shutil.copy(S.ROOT / name, OUT / name)
    shutil.copytree(S.ROOT / "assets", OUT / "assets", dirs_exist_ok=True)
    print(len(deals), "건,", len(apts), "개 단지 저장")


if __name__ == "__main__":
    main()
