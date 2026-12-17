import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def load_key():
    for name in (".env", ".env.txt"):  # 메모장이 .txt를 붙여 저장한 경우도 허용
        path = ROOT / name
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            k, sep, v = line.partition("=")
            v = v.strip().strip("\"'")
            if sep and k.strip() == "DATA_GO_KR_API_KEY" and v:
                return urllib.parse.unquote(v)
    return ""
