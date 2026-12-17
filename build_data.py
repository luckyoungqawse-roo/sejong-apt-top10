"""세종시 상가(소상공인시장진흥공단)와 생활시설(OpenStreetMap)을 data 폴더에 저장한다.
실행: python build_data.py   (분기에 한 번쯤 다시 실행하면 최신 정보가 된다)
"""
import json
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

from config import load_key

DATA = Path(__file__).resolve().parent / "data"
OFFICE = (36.46215, 127.28065)
UA = {"User-Agent": "sejong-apt-dashboard/1.0"}
BBOX = "36.40,127.10,36.75,127.43"
OVERPASS = ["https://overpass-api.de/api/interpreter",
            "https://overpass.private.coffee/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter"]
OSM_QUERY = f"""[out:json][timeout:170][bbox:{BBOX}];
(nwr[highway=bus_stop];nwr[railway=station];
 nwr[amenity~"^(school|kindergarten|college|university|library|townhall|police|fire_station|post_office|hospital|community_centre|parking|bus_station)$"];
 nwr[shop~"^(supermarket|mall|department_store)$"];
 nwr[leisure~"^(park|sports_centre)$"][name];
 nwr[landuse=residential][name];nwr[building=apartments][name];);
out center tags;"""


def stores():
    key = load_key()
    def page(n):
        q = urllib.parse.urlencode({"serviceKey": key, "divId": "ctprvnCd", "key": 36,
                                    "numOfRows": 1000, "pageNo": n, "type": "json"})
        url = f"https://apis.data.go.kr/B553077/api/open/sdsc2/storeListInDong?{q}"
        for attempt in range(4):
            try:
                return json.loads(urllib.request.urlopen(url, timeout=60).read())
            except (OSError, ValueError) as e:
                error = type(e).__name__
                time.sleep(2 * attempt + 1)
        raise SystemExit(f"상가정보 {n}쪽을 받지 못했습니다: {error}")
    first = page(1)
    pages = -(-int(first["body"]["totalCount"]) // 1000)
    with ThreadPoolExecutor(3) as pool:
        rest = list(pool.map(page, range(2, pages + 1)))
    rows = [{"n": (s["bizesNm"] + " " + (s["brchNm"] or "")).strip(), "l": s["indsLclsNm"],
             "m": s["indsMclsNm"], "s": s["indsSclsNm"], "jibun": s["lnoAdr"], "road": s["rdnmAdr"],
             "lat": float(s["lat"]), "lon": float(s["lon"])}
            for p in [first, *rest] for s in p["body"]["items"]]
    save("stores.json", {"asof": first["header"]["stdrYm"], "items": rows})


def overpass(query, minimum):
    body = urllib.parse.urlencode({"data": query}).encode()
    for attempt in range(9):
        host = OVERPASS[attempt % 3]
        try:
            res = json.loads(urllib.request.urlopen(urllib.request.Request(host, body, UA), timeout=200).read())
            if len(res["elements"]) >= minimum:
                return res["elements"]
            print(host, "결과 부족", res.get("remark"))
        except (OSError, ValueError) as e:
            print(host, e)
        time.sleep(10)
    raise SystemExit("OpenStreetMap 서버가 응답하지 않습니다. 나중에 다시 실행하세요.")


def osm():
    rows = []
    for e in overpass(OSM_QUERY, 500):
        c = e.get("center", e)
        if "lat" in c:
            rows.append({"t": e.get("tags", {}), "lat": c["lat"], "lon": c["lon"]})
    save("osm.json", {"asof": date.today().isoformat(), "items": rows})


def extra():
    """약도용 사무소 주변 도로와, 세종 남쪽에서 이용하는 대전 지하철 반석역"""
    def get(url):
        return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read())
    box = f"{OFFICE[1] - .008},{OFFICE[0] - .006},{OFFICE[1] + .008},{OFFICE[0] + .006}"
    elements = get(f"https://api.openstreetmap.org/api/0.6/map.json?bbox={box}")["elements"]
    nodes = {e["id"]: [e["lat"], e["lon"]] for e in elements if e["type"] == "node"}
    save("office_roads.json", {"items": [
        {"kind": e["tags"]["highway"], "name": e["tags"].get("name", ""),
         "pts": [nodes[n] for n in e["nodes"] if n in nodes]}
        for e in elements if e["type"] == "way" and "highway" in e.get("tags", {})]})
    q = urllib.parse.urlencode({"format": "json", "limit": 5, "q": "Banseok Station Daejeon"})
    found = [r for r in get(f"https://nominatim.openstreetmap.org/search?{q}") if r["class"] == "railway" and r["type"] == "station"]
    save("stations.json", {"items": [{"t": {"name": "반석역(대전 1호선)", "railway": "station"},
                                      "lat": float(r["lat"]), "lon": float(r["lon"])} for r in found[:1]]})


def save(name, data):
    DATA.mkdir(exist_ok=True)
    (DATA / name).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(name, len(data["items"]), "건 저장")


if __name__ == "__main__":
    for job in (stores, osm, extra):
        if len(sys.argv) < 2 or job.__name__ in sys.argv[1:]:
            job()
