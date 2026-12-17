"""세종시 아파트 TOP10 대시보드 서버 (추가 설치 없이 Python 기본 기능만 사용)
실행: python server.py  ->  http://localhost:8765
"""
import json
import math
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from statistics import mean, median

from config import ROOT, load_key

PORT = 8765
BASE = "https://apis.data.go.kr/1613000/"
DEAL_API = {"sale": "RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev",
            "rent": "RTMSDataSvcAptRent/getRTMSDataSvcAptRent"}
SEJONG = "36110"
CACHE_SECONDS = 3600
MAX_DAYS = 366
STATIC = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css"),
          "/assets/agent.jpg": ("assets/agent.jpg", "image/jpeg"),
          "/assets/office.jpg": ("assets/office.jpg", "image/jpeg")}
cache, locks = {}, defaultdict(threading.Lock)


class ApiError(Exception):
    """화면에 그대로 보여줄 오류. 인증키가 든 주소는 절대 넣지 않는다."""


# ---------- 공공데이터포털 호출 ----------
def call(path, **params):
    key = load_key()
    if not key:
        raise ApiError(".env 파일에 DATA_GO_KR_API_KEY가 없습니다.")
    url = f"{BASE}{path}?{urllib.parse.urlencode({'serviceKey': key, **params})}"
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as res:
                return res.read()
        except urllib.error.HTTPError as e:
            if e.code < 500:
                raise ApiError({401: "인증키가 올바르지 않습니다.", 403: "이 API의 활용신청이 필요합니다.",
                                429: "오늘의 호출 한도를 넘었습니다."}.get(e.code, f"API 오류 (HTTP {e.code})")) from None
            error = f"HTTP {e.code}"
        except OSError as e:
            error = type(e).__name__
        time.sleep(1 + attempt)
    raise ApiError(f"공공데이터포털에 연결하지 못했습니다. ({error})")


def text(item, tag):
    return (item.findtext(tag) or "").strip()


def number(s):
    return int(s.replace(",", "") or 0)


def parse(item, api):
    if text(item, "cdealType"):  # 해제된 거래 제외
        return None
    try:
        if api == "sale":
            price, monthly, kind = number(text(item, "dealAmount")), 0, "sale"
            bonbun, bubun = number(text(item, "roadNmBonbun")), number(text(item, "roadNmBubun"))
            road = f"{text(item, 'roadNm')} {bonbun}" + (f"-{bubun}" if bubun else "")
        else:
            price, monthly = number(text(item, "deposit")), number(text(item, "monthlyRent"))
            kind, road = ("wolse" if monthly else "jeonse"), text(item, "roadnm")
        return {
            "seq": text(item, "aptSeq") or text(item, "umdNm") + text(item, "aptNm"),
            "apt": text(item, "aptNm"), "dong": text(item, "umdNm"), "jibun": text(item, "jibun"),
            "road": road, "built": text(item, "buildYear"), "kind": kind, "price": price,
            "monthly": monthly, "area": float(text(item, "excluUseAr")), "floor": text(item, "floor"),
            "contract": text(item, "contractType"),
            "date": date(int(text(item, "dealYear")), int(text(item, "dealMonth")), int(text(item, "dealDay"))).isoformat(),
        }
    except ValueError:
        return None


def month_deals(api, ym):
    with locks[api, ym]:  # 같은 달을 동시에 두 번 받지 않게 한다
        hit = cache.get((api, ym))
        if hit and time.time() - hit[0] < CACHE_SECONDS:
            return hit[1]
        deals, seen, page = [], 0, 1
        while True:
            try:
                root = ET.fromstring(call(DEAL_API[api], LAWD_CD=SEJONG, DEAL_YMD=ym, pageNo=page, numOfRows=1000))
            except ET.ParseError:
                raise ApiError("공공데이터포털 응답을 읽지 못했습니다.") from None
            if (root.findtext(".//resultCode") or "0").strip("0"):
                raise ApiError(f"API 오류: {root.findtext('.//resultMsg')}")
            items = root.findall(".//item")
            seen += len(items)
            deals += [d for d in (parse(i, api) for i in items) if d]
            if not items or seen >= int(root.findtext(".//totalCount") or 0):
                break
            page += 1
        cache[api, ym] = (time.time(), deals)
        return deals


def months_between(start, end):
    y, m, out = start.year, start.month, []
    while (y, m) <= (end.year, end.month):
        out.append(f"{y}{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def load(apis, start, end):
    jobs = [(a, ym) for a in apis for ym in months_between(start, end)]
    with ThreadPoolExecutor(4) as pool:
        parts = list(pool.map(lambda j: month_deals(*j), jobs))
    lo, hi = start.isoformat(), end.isoformat()
    return [d for p in parts for d in p if lo <= d["date"] <= hi]


def year_start(end):
    return (end.replace(day=1) - timedelta(days=335)).replace(day=1)


def apts(_):
    """동별·아파트별 선택 목록: 최근 1년에 거래가 있는 단지"""
    seen = {d["seq"]: d for d in load(["sale", "rent"], year_start(date.today()), date.today())}
    return {"items": [{k: d[k] for k in ("seq", "apt", "dong")} for d in seen.values()]}


# ---------- TOP10 ----------
def top(q):
    def mine(d):  # 읍면 지역은 "조치원읍 신흥리"처럼 오므로 첫 낱말로 묶는다
        return d["kind"] == kind and (not q.get("dong") or d["dong"].split()[0] == q["dong"])

    kind = q.get("kind") if q.get("kind") in ("sale", "jeonse", "wolse") else "sale"
    apis = ["sale" if kind == "sale" else "rent"]
    today = date.today()
    if q.get("from") and q.get("to"):
        try:
            start, end = sorted((date.fromisoformat(q["from"]), date.fromisoformat(q["to"])))
        except ValueError:
            raise ApiError("날짜 형식이 올바르지 않습니다.") from None
        end = min(end, today)
        if start > end or (end - start).days >= MAX_DAYS:
            raise ApiError("기간은 오늘까지, 최대 1년으로 선택해 주세요.")
        rows = [d for d in load(apis, start, end) if mine(d)]
    else:
        days = {"day": 1, "week": 7}.get(q.get("preset"), 30)
        start, end = today - timedelta(days=days - 1), today
        if days == 1:  # 신고가 늦게 올라오므로 거래가 있는 가장 최근 날을 쓴다
            recent = [d for d in load(apis, today - timedelta(days=40), today) if mine(d)]
            if recent:
                start = end = date.fromisoformat(max(d["date"] for d in recent))
        rows = [d for d in load(apis, start, end) if mine(d)]
    groups = defaultdict(list)
    for d in rows:
        groups[d["seq"]].append(d)
    rank = (lambda d: (d["monthly"], d["price"])) if kind == "wolse" else (lambda d: (d["price"],))
    out = []
    for seq, ds in groups.items():
        best = max(ds, key=rank)
        out.append({k: best[k] for k in ("seq", "apt", "dong", "road", "built", "price", "monthly", "area", "floor", "date")}
                   | {"count": len(ds)})
    if q.get("sort") == "count":
        out.sort(key=lambda g: (g["count"], *rank(g), g["seq"]), reverse=True)
    else:
        out.sort(key=lambda g: (*rank(g), g["count"], g["seq"]), reverse=True)
    out = out[:10]
    for g in out:
        g["pos"] = locate(g["apt"], g["dong"], g["road"], groups[g["seq"]][0]["jibun"])
    return {"from": start.isoformat(), "to": end.isoformat(), "total": len(rows),
            "complexes": len(groups), "avg": mean(d["price"] for d in rows) if rows else 0,
            "avgMonthly": mean(d["monthly"] for d in rows) if rows else 0, "items": out}


# ---------- 위치와 주변 정보 ----------
def read_data(name):
    path = ROOT / "data" / name
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"asof": "", "items": []}


STORES, OSM = read_data("stores.json"), read_data("osm.json")
STATIONS, ROADS = read_data("stations.json"), read_data("office_roads.json")
ADDR, ROAD_NUM = defaultdict(list), defaultdict(list)
for s in STORES["items"]:
    if "업소명없음" in s["n"]:
        s["n"] = "(상호 미등록)"
    s["jibun"] = " ".join(s["jibun"].split()[2:])
    s["road"] = " ".join(s["road"].split()[2:])
    ADDR[s["jibun"]].append(s)
    last = s["road"].split()[-2:]
    ADDR[" ".join(last)].append(s)
    if len(last) == 2 and last[1].split("-")[0].isdigit():
        ROAD_NUM[last[0]].append((int(last[1].split("-")[0]), s))


def squash(name):
    return re.sub(r"[\s()\[\]·,.\-]|아파트|세종시|세종", "", name).lower()


HOMES = [(squash(o["t"]["name"]), o) for o in OSM["items"]
         if o["t"].get("name") and (o["t"].get("landuse") == "residential" or o["t"].get("building") == "apartments")
         and 36.40 < o["lat"] < 36.74 and 127.12 < o["lon"] < 127.41]


def meters(lat1, lon1, lat2, lon2):
    x = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    return 6371000 * math.hypot(x, math.radians(lat2 - lat1))


def near(a, b, limit):
    return meters(a["lat"], a["lon"], b["lat"], b["lon"]) < limit


def locate(apt, dong, road, jibun):
    """단지 좌표. 주소가 같은 상가 -> 지도의 단지명 -> 같은 도로의 가까운 번지 순으로 찾는다."""
    hits = ADDR.get(f"{dong} {jibun}") or ADDR.get(road)
    addr = {"lat": median(s["lat"] for s in hits), "lon": median(s["lon"] for s in hits)} if hits else None
    name = squash(apt)
    village = re.match(r"(.+?마을)(\d+단지)", name)
    prefix = village[0] if village else name
    homes = [o for n, o in HOMES if len(prefix) > 2 and (n.startswith(prefix) or n == name)]
    if addr:  # 이름이 같은 다른 곳을 잡지 않도록 주소 근처만 인정
        homes = [o for o in homes if near(o, addr, 700)]
    if homes:
        return {"lat": median(o["lat"] for o in homes), "lon": median(o["lon"] for o in homes), "exact": True}
    if addr:
        return {**addr, "exact": True}
    parts = road.split()
    if len(parts) == 2 and ROAD_NUM.get(parts[0]):
        n = int(re.match(r"\d*", parts[1])[0] or 0)
        gap, s = min(((abs(v - n), s) for v, s in ROAD_NUM[parts[0]]), key=lambda t: t[0])
        if gap <= 60:
            return {"lat": s["lat"], "lon": s["lon"], "exact": False}
    return None


def nearest(pos, rows, limit, n):
    found = []
    for r in rows:
        if abs(r["lat"] - pos["lat"]) > limit / 100000 or abs(r["lon"] - pos["lon"]) > limit / 80000:
            continue
        d = meters(pos["lat"], pos["lon"], r["lat"], r["lon"])
        if d <= limit:
            found.append({"name": r.get("n") or r["t"].get("name") or "이름 없음", "m": round(d),
                          "lat": r["lat"], "lon": r["lon"]})
    found.sort(key=lambda r: r["m"])
    unique, seen = [], set()
    for r in found:
        key = (r["name"], r["m"] if r["name"].startswith("(") else 0)
        if key not in seen:
            seen.add(key)
            unique.append(r)
    return {"count": len(unique), "items": unique[:n]}


for o in OSM["items"]:
    if o["t"].get("railway") == "station" and o["t"].get("name") and not o["t"]["name"].endswith(("역", ")")):
        o["t"]["name"] += "역"


def osm_rows(key, *values, name=None):
    return [o for o in OSM["items"] if o["t"].get(key) in values and o["t"].get("name")
            and (not name or re.search(name, o["t"]["name"]))]


def store_rows(test):
    return [s for s in STORES["items"] if test(s)]


BIG = r"이마트(?!24)|홈플러스|코스트코|롯데마트|하나로마트|농협.*마트|싱싱장터|익스프레스|노브랜드|GS더프레시|지에스더프레시"
INFRA = [  # (이름, 자료, 찾는 반경 m)
    ("철도·지하철역", osm_rows("railway", "station") + STATIONS["items"], 30000),
    ("버스정류장", osm_rows("highway", "bus_stop"), 1500),
    ("대형마트·기업형 슈퍼", store_rows(lambda s: s["m"] == "종합 소매" and re.search(BIG, s["n"]))
     + osm_rows("shop", "supermarket", "mall", "department_store", name=BIG + "|백화점|플라자|아울렛"), 8000),
    ("슈퍼마켓", store_rows(lambda s: s["s"] == "슈퍼마켓"), 2000),
    ("편의점", store_rows(lambda s: s["s"] == "편의점"), 2000),
    ("유치원·어린이집", osm_rows("amenity", "kindergarten") + osm_rows("amenity", "school", name="유치원|어린이집"), 2500),
    ("초등학교", osm_rows("amenity", "school", name="초등학교"), 3000),
    ("중학교", osm_rows("amenity", "school", name="중학교"), 4000),
    ("고등학교", osm_rows("amenity", "school", name="고등학교|영재학교|국제고"), 5000),
    ("병원", store_rows(lambda s: s["m"] == "병원") + osm_rows("amenity", "hospital"), 10000),
    ("의원", store_rows(lambda s: s["m"] == "의원"), 3000),
    ("약국", store_rows(lambda s: s["s"] == "약국"), 3000),
    ("공원", osm_rows("leisure", "park"), 2500),
    ("도서관", osm_rows("amenity", "library"), 4000),
    ("체육시설", osm_rows("leisure", "sports_centre") + store_rows(lambda s: re.search("체력단련|수영장|헬스|테니스|종합 스포츠", s["s"])), 2500),
    ("주민센터·관공서", osm_rows("amenity", "townhall", "community_centre"), 4000),
    ("경찰서·지구대", osm_rows("amenity", "police"), 6000),
    ("소방서·119", osm_rows("amenity", "fire_station"), 6000),
    ("우체국", osm_rows("amenity", "post_office"), 5000),
]
KEY_TYPES = [("음식점", lambda s: s["l"] == "음식" and s["m"].strip() not in ("비알코올", "주점") and s["s"] != "카페"),
             ("카페", lambda s: s["s"] == "카페"), ("빵집", lambda s: "빵" in s["s"]),
             ("치킨", lambda s: "치킨" in s["s"]), ("주점", lambda s: s["m"] == "주점"),
             ("편의점", lambda s: s["s"] == "편의점"), ("학원·교육", lambda s: s["l"] == "교육"),
             ("미용·뷰티", lambda s: s["m"] == "이용·미용"), ("병의원", lambda s: s["m"] in ("의원", "병원")),
             ("약국", lambda s: s["s"] == "약국"), ("세탁소", lambda s: s["m"] == "세탁"),
             ("헬스·스포츠", lambda s: s["m"] == "스포츠 서비스"), ("반려동물", lambda s: s["m"] in ("수의", "애완동물·용품 소매")),
             ("부동산", lambda s: s["l"] == "부동산")]


def market(pos):
    all_rows = []
    for s in STORES["items"]:
        if abs(s["lat"] - pos["lat"]) < .0105 and abs(s["lon"] - pos["lon"]) < .013:
            d = meters(pos["lat"], pos["lon"], s["lat"], s["lon"])
            if d <= 1000:
                all_rows.append((d, s))
    all_rows.sort(key=lambda t: t[0])
    out = {}
    for radius in (300, 500, 1000):
        rows = [s for d, s in all_rows if d <= radius]
        out[radius] = {
            "total": len(rows), "density": round(len(rows) / (math.pi * (radius / 1000) ** 2)),
            "groups": Counter(s["l"] for s in rows).most_common(),
            "details": Counter(s["s"] for s in rows).most_common(10),
            "keys": [[n, sum(1 for s in rows if test(s))] for n, test in KEY_TYPES]}
    return {"asof": STORES["asof"], "radius": out,
            "stores": [{"name": s["n"], "l": s["l"], "s": s["s"], "road": s["road"], "m": round(d),
                        "lat": s["lat"], "lon": s["lon"]} for d, s in all_rows]}


# ---------- 단지 정보 (K-apt) ----------
def kapt_json(path, **params):
    try:
        data = json.loads(call(path, **params))
        body = data.get("response", data)["body"]
    except (ValueError, KeyError, TypeError):
        raise ApiError("단지정보 응답을 읽지 못했습니다.") from None
    return body.get("item") or body.get("items") or {}


def kapt_list():
    with locks["kapt"]:
        if "kapt" not in cache:
            rows = kapt_json("AptListService4/getSigunguAptList4", sigunguCode=SEJONG, pageNo=1, numOfRows=1000)
            cache["kapt"] = rows.get("item", []) if isinstance(rows, dict) else rows
        return cache["kapt"]


def kapt(apt, dong):
    """공동주택 목록·기본정보 활용신청이 승인되면 자동으로 채워진다."""
    try:
        name = squash(apt)
        village = re.match(r".+?마을\d+단지", name)
        prefix = village[0] if village else name
        found = [r for r in kapt_list() if squash(r.get("kaptName", "")).startswith(prefix)]
        found.sort(key=lambda r: dong.split()[-1] not in json.dumps(r, ensure_ascii=False))
        if not found:
            return {"status": "missing"}
        code = found[0]["kaptCode"]
        if ("kapt", code) not in cache:
            cache["kapt", code] = {**kapt_json("AptBasisInfoServiceV6/getAphusBassInfoV6", kaptCode=code),
                                   **kapt_json("AptBasisInfoServiceV6/getAphusDtlInfoV6", kaptCode=code)}
        return {"status": "ok", "info": cache["kapt", code]}
    except ApiError as e:
        return {"status": "need" if "활용신청" in str(e) else "error", "message": str(e)}


def detail(q):
    today = date.today()
    start = year_start(today)
    end = today
    try:  # 고른 기간이 1년보다 전이면 그 시점 기준 1년을 본다
        if q.get("to") and date.fromisoformat(q["to"]) < start:
            end = date.fromisoformat(q["to"])
            start = year_start(end)
    except ValueError:
        pass
    deals = [d for d in load(["sale", "rent"], start, end) if d["seq"] == q.get("seq")]
    if not deals:
        raise ApiError("이 단지의 거래를 찾지 못했습니다.")
    deals.sort(key=lambda d: d["date"], reverse=True)
    a = deals[0]
    pos = locate(a["apt"], a["dong"], a["road"], a["jibun"])
    areas = []
    for area in sorted({round(d["area"]) for d in deals}):
        ds = [d for d in deals if round(d["area"]) == area]
        row = {"area": area, "pyeong": round(area / 3.305785, 1)}
        for kind in ("sale", "jeonse", "wolse"):
            ks = [d for d in ds if d["kind"] == kind]
            row[kind] = {"n": len(ks), "avg": mean(d["price"] for d in ks), "monthly": mean(d["monthly"] for d in ks)} if ks else None
        areas.append(row)
    trend = []
    for ym in months_between(start, end):
        key = f"{ym[:4]}-{ym[4:]}"
        row = {"ym": key}
        for kind in ("sale", "jeonse"):  # 면적 구성이 달라도 비교되게 평당가로 본다
            ks = [d["price"] / d["area"] * 3.305785 for d in deals if d["kind"] == kind and d["date"].startswith(key)]
            row[kind] = round(mean(ks)) if ks else None
            row[kind + "N"] = len(ks)
        trend.append(row)
    ratios = [r["jeonse"]["avg"] / r["sale"]["avg"] * 100 for r in areas if r["sale"] and r["jeonse"]]
    return {"apt": {k: a[k] for k in ("seq", "apt", "dong", "jibun", "road", "built")}, "pos": pos,
            "from": start.isoformat(), "to": end.isoformat(),
            "counts": Counter(d["kind"] for d in deals), "maxFloor": max((int(d["floor"]) for d in deals if d["floor"].lstrip("-").isdigit()), default=None),
            "ratio": round(mean(ratios)) if ratios else None, "areas": areas, "trend": trend,
            "recent": [{k: d[k] for k in ("date", "kind", "price", "monthly", "area", "floor", "contract")} for d in deals[:60]],
            "kapt": kapt(a["apt"], a["dong"]),
            "infra": [{"name": n, "limit": lim, **nearest(pos, rows, lim, 5)} for n, rows, lim in INFRA] if pos else [],
            "infraAsof": OSM["asof"], "market": market(pos) if pos else None}


OFFICE = {"lat": 36.46215, "lon": 127.28065}


def office(_):
    """약도 재료: 사무소 주변 도로와 눈에 띄는 시설"""
    marks = [o for o in OSM["items"] if o["t"].get("name") and near(o, OFFICE, 650)
             and (o["t"].get("highway") == "bus_stop" or o["t"].get("amenity") in
                  ("school", "townhall", "police", "fire_station", "post_office", "library", "bus_station", "community_centre"))]
    return {**OFFICE, "roads": ROADS["items"],
            "marks": [{"name": o["t"]["name"], "bus": o["t"].get("highway") == "bus_stop",
                       "lat": o["lat"], "lon": o["lon"]} for o in marks]}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path in STATIC:  # 정해진 파일만 내보낸다 (.env 노출 방지)
            name, ctype = STATIC[url.path]
            return self.reply(200, (ROOT / name).read_bytes(), ctype)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        routes = {"/api/top": top, "/api/detail": detail, "/api/office": office, "/api/apts": apts}
        if url.path not in routes:
            return self.reply(404, b"Not found", "text/plain")
        try:
            data = routes[url.path](q)
        except ApiError as e:
            data = {"error": str(e)}
        self.reply(200, json.dumps(data, ensure_ascii=False).encode(), "application/json")

    def reply(self, status, body, ctype):
        self.send_response(status)
        self.send_header("Content-Type", ctype if ctype.startswith("image") else f"{ctype}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def warm_up():
    try:
        load(["sale", "rent"], date.today() - timedelta(days=335), date.today())
    except ApiError as e:
        print("미리 불러오기 실패:", e, flush=True)


def already_running():
    try:
        with urllib.request.urlopen(f"http://localhost:{PORT}/", timeout=3) as res:
            return "세종시 아파트 TOP10" in res.read().decode("utf-8", "replace")
    except OSError:
        return False


if __name__ == "__main__":
    address = f"http://localhost:{PORT}"
    if already_running():
        print(f"이미 켜져 있습니다: {address}", flush=True)
    else:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
        print(f"세종시 아파트 TOP10: {address}\n이 창을 닫으면 대시보드가 꺼집니다.", flush=True)
        threading.Thread(target=warm_up, daemon=True).start()
    if "--open" in sys.argv:
        webbrowser.open(address)
    if "server" in globals():
        server.serve_forever()
