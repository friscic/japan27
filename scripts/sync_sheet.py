#!/usr/bin/env python3
"""Snapshot the JAPAN_27 Google Sheet into data/sheets.js.

Display text comes from the per-tab CSV export (keeps number/currency formatting);
link targets come from HYPERLINK() formulas in the XLSX export, which CSV drops.
Entry rows on photo tabs get a Wikipedia lead image (with Commons credit/license):
sights search by their own name, food/shop spots fall back to their district or city.
Standard library only: run with `python3 scripts/sync_sheet.py`.
"""
import csv
import io
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

SHEET_ID = "13_P8v-LiDDW74Y5mmXi3wHgAF-IKHA7rkPqMQJixJGk"
# (display name, gid, name inside the XLSX workbook, photo mode). Hidden tabs are skipped on purpose.
# Photo mode: "sight" = search each entry's own name, "area" = search the row's district/city,
# "trip" = destination city per day / city highlights, "route" = hotel district.
TABS = [
    ("Trip", "531500236", "TRIP", "trip"),
    ("Route", "47034765", "Route", "route"),
    ("See", "1528842719", "See", "sight"),
    ("Food & Shop", "55862419", "Foodn Buy", "area"),
    ("Budget", "37672109", "€", None),
]
WIKI_API = "https://en.wikipedia.org/w/api.php"
# Wikimedia asks API clients to identify themselves with a contact.
USER_AGENT = "japan27-sync/1.0 (https://github.com/friscic/japan27)"
# Search terms for sights whose own name reliably hits the wrong article.
SIGHT_SEARCH_OVERRIDES = {"Godzilla": "Golden Gai", "Nagoya Castle": "Nagoya Castle Honmaru Palace"}
PHOTO_EXT = (".jpg", ".jpeg", ".webp")
BASE = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export"
# A .js file (not .json) so index.html works when opened directly from disk, too.
OUT = Path(__file__).resolve().parent.parent / "data" / "sheets.js"

NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def cell_ref_to_rc(ref: str) -> tuple[int, int]:
    match = re.fullmatch(r"([A-Z]+)(\d+)", ref)
    if not match:
        raise ValueError(f"Unexpected cell reference: {ref}")
    col = 0
    for ch in match.group(1):
        col = col * 26 + (ord(ch) - 64)
    return int(match.group(2)) - 1, col - 1


# A HYPERLINK url argument is a chain of "literal" and ENCODEURL("literal") joined by &.
TOKEN = re.compile(r'\s*(?:ENCODEURL\(\s*"((?:[^"]|"")*)"\s*\)|"((?:[^"]|"")*)")\s*(&)?')


def eval_url_expr(expr: str) -> str | None:
    pos, parts = 0, []
    while pos < len(expr):
        m = TOKEN.match(expr, pos)
        if not m:
            return None
        if m.group(1) is not None:
            parts.append(urllib.parse.quote(m.group(1).replace('""', '"'), safe=""))
        else:
            parts.append(m.group(2).replace('""', '"'))
        pos = m.end()
        if not m.group(3):
            break
    rest = expr[pos:].lstrip()
    if rest and not rest.startswith(","):
        return None
    return "".join(parts) or None


def extract_hyperlinks(xlsx: bytes) -> dict[str, dict[tuple[int, int], str]]:
    links: dict[str, dict[tuple[int, int], str]] = {}
    with zipfile.ZipFile(io.BytesIO(xlsx)) as zf:
        wb = ET.fromstring(zf.read("xl/workbook.xml"))
        rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        targets = {r.get("Id"): r.get("Target") for r in rels.iter(f"{{{REL_NS}}}Relationship")}
        for sheet in wb.iter(f"{{{NS['m']}}}sheet"):
            target = targets[sheet.get(f"{{{NS['r']}}}id")].lstrip("/")
            path = target if target.startswith("xl/") else f"xl/{target}"
            root = ET.fromstring(zf.read(path))
            found = {}
            for c in root.iter(f"{{{NS['m']}}}c"):
                f = c.find("m:f", NS)
                if f is None or not f.text or "HYPERLINK(" not in f.text.upper():
                    continue
                inner = f.text[f.text.upper().index("HYPERLINK(") + len("HYPERLINK("):]
                url = eval_url_expr(inner)
                if url and url.startswith(("http://", "https://")):
                    found[cell_ref_to_rc(c.get("r"))] = url
            links[sheet.get("name")] = found
    return links


def trim(rows: list[list[str]]) -> list[list[str]]:
    rows = [[v.strip() for v in row] for row in rows]
    while rows and not any(rows[-1]):
        rows.pop()
    width = max((i + 1 for row in rows for i, v in enumerate(row) if v), default=0)
    return [row[:width] + [""] * (width - len(row)) for row in rows]


def strip_html(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", text or "")).strip()


def wiki_get(params: dict) -> dict:
    query = urllib.parse.urlencode({**params, "format": "json", "formatversion": "2"})
    return json.loads(fetch(f"{WIKI_API}?{query}"))


_image_cache: dict[tuple, dict | None] = {}


def words(text: str) -> set[str]:
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return {w for w in re.split(r"[^a-z0-9]+", plain) if len(w) >= 4}


def find_image(query: str, must_share: frozenset = frozenset()) -> dict | None:
    """Lead photo of the best Wikipedia hit for `query`, or None.

    If `must_share` is given, the article title must contain one of those words, which
    stops generic matches like "Economy of Japan" for a specific building."""
    key = (query, must_share)
    if key in _image_cache:
        return _image_cache[key]
    result = None
    try:
        pages = wiki_get({
            "action": "query", "generator": "search", "gsrsearch": query, "gsrlimit": "5",
            "prop": "pageimages", "piprop": "thumbnail|name", "pithumbsize": "640",
        }).get("query", {}).get("pages", [])
        pages = sorted(pages, key=lambda p: p.get("index", 99))
        page = next((p for p in pages
                     if p.get("thumbnail") and p.get("pageimage", "").lower().endswith(PHOTO_EXT)
                     and (not must_share or must_share & words(p["title"]))), None)
        if page:
            info = wiki_get({
                "action": "query", "titles": f"File:{page['pageimage']}",
                "prop": "imageinfo", "iiprop": "extmetadata|url",
            })["query"]["pages"][0].get("imageinfo", [{}])[0]
            meta = info.get("extmetadata", {})
            thumb = page["thumbnail"]
            result = {
                "src": thumb["source"].split("?", 1)[0], "w": thumb.get("width"), "h": thumb.get("height"),
                "page": page["title"],
                "file": info.get("descriptionurl", ""),
                "artist": strip_html(meta.get("Artist", {}).get("value", ""))[:80],
                "license": strip_html(meta.get("LicenseShortName", {}).get("value", "")),
            }
    except (OSError, ValueError, KeyError, IndexError) as exc:
        # A missing photo shouldn't break the sync; report it so it can be fixed.
        print(f"  ! image lookup failed for {query!r}: {exc}", file=sys.stderr)
    _image_cache[key] = result
    return result


def photo_for(mode: str, row: list[str]) -> dict | None:
    first = row[0].split("\n")[0]
    if mode == "area":
        return area_image(first)
    if mode != "sight":
        return None
    city = re.sub(r"^Stop\s+\d+\s*·\s*", "", first)
    name = re.sub(r"^📍\s*", "", row[1])
    city_words = words(city)
    # "Peace Memorial Park & Dome" -> try each named part, then the city as a fallback.
    for part in re.split(r"\s*(?:&|,)\s*", name):
        part = re.sub(r"\([^)]*\)", "", part).strip()
        part = SIGHT_SEARCH_OVERRIDES.get(part, part)
        significant = frozenset(words(part) - city_words)
        if not significant:
            continue
        image = find_image(f"{part} {city}", significant)
        if image:
            return image
    return find_image(city)


def area_image(label: str) -> dict | None:
    """"Tokyo (Shibuya)" -> photo of Shibuya, Tokyo; plain "Kyoto" -> photo of Kyoto."""
    district = re.search(r"\(([^)]+)\)", label)
    return find_image(f"{district.group(1)} {label.split(' (')[0]}" if district else label)


PLACE_ALIASES = {"VIE": "Vienna"}


def photo_target(mode: str, row: list[dict], raw: list[str]) -> tuple[int, dict | None] | None:
    """(column to attach the photo to, photo) for a data row, or None if the row gets no photo."""
    if mode in ("sight", "area"):
        if not (len(row) > 1 and raw[0] and "href" in row[1]):
            return None
        return 1, (photo_for(mode, raw))
    first_lines = raw[0].split("\n") if raw and raw[0] else []
    if mode == "trip":
        # Daily schedule rows: "2027-02-07\nTokyo 🚆 Yokohama" -> destination city.
        if len(first_lines) > 1 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", first_lines[0]):
            dest = re.split(r"\s*(?:🚆|✈️?)\s*", first_lines[1])[-1]
            dest = re.sub(r"\s*\(.*\)", "", dest).strip()
            return 0, find_image(PLACE_ALIASES.get(dest, dest))
        # City highlights rows: "Kyoto" | "~1.43M" | ...
        if len(first_lines) == 1 and len(raw) > 1 and raw[1].startswith("~"):
            return 0, find_image(first_lines[0])
        return None
    if mode == "route":
        # Hotel rows: "Tokyo (Shibuya)\nAPA Hotel ..." with the hotel linked.
        if len(first_lines) > 1 and "href" in row[0]:
            return 0, area_image(first_lines[0])
    return None


def main() -> int:
    links = extract_hyperlinks(fetch(f"{BASE}?format=xlsx"))
    tabs = []
    for title, gid, xlsx_name, photo_mode in TABS:
        text = fetch(f"{BASE}?format=csv&gid={gid}").decode("utf-8")
        rows = trim(list(csv.reader(io.StringIO(text))))
        sheet_links = links.get(xlsx_name, {})
        cells = [
            [{"v": v, **({"href": sheet_links[(r, c)]} if (r, c) in sheet_links else {})}
             for c, v in enumerate(row)]
            for r, row in enumerate(rows)
        ]
        photos = 0
        if photo_mode:
            for row, raw in zip(cells, rows):
                target = photo_target(photo_mode, row, raw)
                if target and target[1]:
                    row[target[0]]["img"] = target[1]
                    photos += 1
        tabs.append({"title": title, "gid": gid, "rows": cells})
        print(f"{title}: {len(rows)} rows, {len(sheet_links)} links, {photos} photos")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps({"sheetId": SHEET_ID, "tabs": tabs}, ensure_ascii=False, indent=1)
    OUT.write_text(f"// Generated by scripts/sync_sheet.py - do not edit by hand.\nwindow.SHEET_DATA = {payload};\n")
    print(f"Wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
