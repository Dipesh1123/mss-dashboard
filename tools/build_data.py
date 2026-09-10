#!/usr/bin/env python3
"""
Build site/data/mss.json from the MSS (Minimum Service Standard) Excel workbooks.

Every workbook is the same `HP MSS Tool 2076` template.

Scores are read from the `Standards` sheet (column D), which is what the
official `Summary Page` totals are computed from (`=Standards!D32`, ...). The
workbooks also carry a hidden flat `DataSheet_Extract` sheet that looks like an
easier source, but it is a secondary mirror and is demonstrably unreliable: in
these files it holds `#REF!` errors (Sisuwakhola) and stale cached values that
contradict the Standards sheet (Kharang 2.2.3.2, Bala 2.6.7.2). Reading the
authoritative sheet instead means every facility reconciles exactly against its
own published totals.

Running it:

    python tools/build_data.py                 # rebuild site/data/mss.json
    python tools/build_data.py --verify        # rebuild + cross-check, non-zero exit on drift
    python tools/build_data.py --root ../..    # point at a different data root

Adding new municipalities needs no code change: drop `<NAME> MSS/*.xlsx` beside
the existing folders and re-run.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import unicodedata
import warnings
from pathlib import Path

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit("openpyxl is required:  pip install -r tools/requirements.txt")

# These workbooks carry a conditional-formatting rule openpyxl cannot parse.
# It is irrelevant to cell values, so silence just that noise.
warnings.filterwarnings("ignore", category=UserWarning, module="openpyxl")

NE_DIGITS = "०१२३४५६७८९"

# Section II (clinical services) is weighted 60% in the official MSS score.
# Source: `Summary Page!C45` == ((0.2*F20)+(0.6*F32)+(0.2*F44))*100
SECTION_WEIGHTS = {"1": 0.2, "2": 0.6, "3": 0.2}

# `Standards` sheet marks the start of an area block with this header pair.
AREA_HEADER = ("क्षेत्र", "कोड")

# Nepali month names -> number. The workbooks spell several of these
# inconsistently, so every observed variant is listed.
NE_MONTHS = {
    "बैशाख": 1, "वैशाख": 1, "बैसाख": 1,
    "जेठ": 2, "जेष्ठ": 2, "जेस्ठ": 2,
    "असार": 3, "अषाढ": 3, "आषाढ": 3,
    "साउन": 4, "श्रावण": 4, "श्रावन": 4,
    "भदौ": 5, "भाद्र": 5,
    "असोज": 6, "आश्विन": 6, "अशोज": 6,
    "कार्तिक": 7, "कातिक": 7,
    "मंसिर": 8, "मङ्सिर": 8, "मार्ग": 8,
    "पुष": 9, "पौष": 9, "पुस": 9,
    "माघ": 10,
    "फाल्गुन": 11, "फागुन": 11,
    "चैत्र": 12, "चैत": 12,
}

# Placeholder text left un-filled in some workbooks' Nepali date cells.
BS_PLACEHOLDERS = {"दिन", "महिना", "साल", "दिन महिना साल"}


# --------------------------------------------------------------------------
# text helpers
# --------------------------------------------------------------------------

def norm(value) -> str | None:
    """NFC-normalise, drop zero-width/ NBSP padding, collapse whitespace.

    Codes in these files are padded inconsistently (NBSP before Nepali
    numerals is common), so every code comparison must go through this.
    """
    if value is None:
        return None
    text = unicodedata.normalize("NFC", str(value))
    text = text.replace(" ", " ").replace("‌", "").replace("‍", "")
    text = " ".join(text.split()).strip()
    return text or None


def ascii_digits(text: str | None) -> str | None:
    """Devanagari numerals -> ASCII, so `२.२.१` and `2.2.1` compare equal."""
    if text is None:
        return None
    return "".join(str(NE_DIGITS.index(c)) if c in NE_DIGITS else c for c in text)


def is_code(text: str | None) -> bool:
    """True for dotted numeric codes like `1.1`, `२.२.४.११.५`, `3.6.5.`.

    Guards against total rows, whose code column holds words such as
    `कुलप्राप्ताङ्क` while still carrying a numeric max score.
    """
    if not text:
        return False
    return bool(re.fullmatch(r"[0-9]+(\.[0-9]+)*\.?", ascii_digits(text)))


def leading_code(text: str | None) -> str | None:
    """Pull a code off the front of a label, e.g. `२.३.६मापदण्ड उपचार…` -> `2.3.6`.

    One standard (`२.३.६`) has an empty code cell and hides its code in the
    label column. Area total rows read `मापदण्ड २.३`, starting with a word
    rather than a digit, so they are not picked up by this.
    """
    if not text:
        return None
    match = re.match(r"([०-९0-9]+(?:\.[०-९0-9]+)*)", text)
    return ascii_digits(match.group(1)) if match else None


def slugify(name: str) -> str:
    slug = re.sub(r"\bhealth\s*post\b", "", name, flags=re.I)
    slug = re.sub(r"[^a-z0-9]+", "-", slug.lower()).strip("-")
    return slug or re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


# --------------------------------------------------------------------------
# taxonomy
# --------------------------------------------------------------------------

def parse_standards_sheet(sheet) -> tuple[list[dict], list[dict]]:
    """Read the areas and scored standards from one workbook's `Standards` sheet.

    A row is a standard when it has a numeric max score and a code — usually in
    the code column, but `२.३.६` leaves that cell empty and prefixes its label
    instead. Statement text is normally in column C; a few standards
    (e.g. `१.३.३.१`) carry theirs in column A, so fall back to A.

    A couple of codes legitimately appear twice (`2.2.3.2`, `3.2.1.1`), so each
    standard also gets a `key` that stays unique.
    """
    areas: list[dict] = []
    standards: list[dict] = []
    previous = (None, None)
    current_area: str | None = None
    seen: dict[str, int] = {}

    for row in range(1, sheet.max_row + 1):
        col_a = norm(sheet.cell(row, 1).value)
        col_b = norm(sheet.cell(row, 2).value)
        col_c = norm(sheet.cell(row, 3).value)
        score = sheet.cell(row, 4).value
        max_score = sheet.cell(row, 5).value

        if previous == AREA_HEADER and is_code(col_b):
            current_area = ascii_digits(col_b)
            areas.append({
                "id": current_area,
                "section": current_area.split(".")[0],
                "name_ne": col_a,
            })
        elif isinstance(max_score, (int, float)) or isinstance(score, (int, float)):
            code = ascii_digits(col_b) if is_code(col_b) else leading_code(col_a)
            if code:
                seen[code] = seen.get(code, 0) + 1
                key = code if seen[code] == 1 else f"{code}~{seen[code]}"
                standards.append({
                    "key": key,
                    "code": code,
                    "code_ne": col_b or code,
                    "area": current_area,
                    "text_ne": col_c or col_a,
                    # A scored row whose max-score cell is blank is still a real
                    # standard — the four 2nd-round Makalu workbooks leave 2.1.4.1's
                    # max empty. The authoritative max comes from the reference
                    # taxonomy anyway, so None here is harmless.
                    "max": int(max_score) if isinstance(max_score, (int, float)) else None,
                    # Blank or #REF! means "not scored", which is not the same as 0.
                    "score": int(score) if isinstance(score, (int, float)) else None,
                })

        previous = (col_a, col_b)

    return areas, standards


def build_taxonomy(path: Path) -> tuple[list[dict], list[dict]]:
    """Areas and standards, read once from a reference workbook.

    Safe to take from a single file: the template is identical across all
    workbooks (verified by comparing all 949 `DataSheet_Extract` headers). Every
    facility is still parsed with the same function and checked against this
    shape, so a divergent workbook fails loudly rather than silently.
    """
    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    areas, standards = parse_standards_sheet(workbook["Standards"])
    workbook.close()
    for standard in standards:
        standard.pop("score", None)
    return areas, standards


# --------------------------------------------------------------------------
# per-facility parsing
# --------------------------------------------------------------------------

# Bikram Sambat runs ~57 years ahead of the Gregorian calendar, so a four-digit
# year above this is BS, not AD. Today's dates are ~2026 AD / ~2083 BS.
BS_YEAR_FLOOR = 2060


def parse_written_date(value) -> tuple[str | None, str | None]:
    """Parse whatever the `Date of Assessment` cell holds into `(ad, bs)`.

    Across these workbooks that cell has held a real datetime, an Excel serial,
    `20/02/2026` (AD), `19/02/2083` (Bikram Sambat), `19-02-083` (BS with the
    century dropped) and plain `0`. Writing a BS date into the AD field would put
    assessments 57 years in the future, so the calendar is decided by the year.

    Returns ISO strings, or None where the value is genuinely absent — never a guess.
    """
    if value in (None, 0, ""):
        return None, None
    if isinstance(value, dt.datetime):
        return value.date().isoformat(), None
    if isinstance(value, dt.date):
        return value.isoformat(), None
    if isinstance(value, (int, float)):
        if value <= 0:
            return None, None
        # Excel serial, 1900 date system (with its leap-year quirk).
        return (dt.date(1899, 12, 30) + dt.timedelta(days=int(value))).isoformat(), None

    text = ascii_digits(norm(value))
    if not text:
        return None, None

    for pattern, order in (
        (r"(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})", "dmy"),
        (r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})", "ymd"),
    ):
        match = re.fullmatch(pattern, text)
        if not match:
            continue
        a, b, c = (int(g) for g in match.groups())
        day, month, year = (a, b, c) if order == "dmy" else (c, b, a)
        # `19-02-083` is 2083 BS with the leading digit dropped.
        if year < 100:
            year += 2000
        if not (1 <= month <= 12 and 1 <= day <= 32):
            return None, None
        if year >= BS_YEAR_FLOOR:
            return None, f"{year:04d}-{month:02d}-{day:02d}"
        try:
            return dt.date(year, month, day).isoformat(), None
        except ValueError:
            return None, None
    return None, None


def parse_bs_date(day, month, year) -> str | None:
    """Nepali (Bikram Sambat) date from the three separate Summary Page cells."""
    day_s, month_s, year_s = norm(day), norm(month), norm(year)
    if not (day_s and month_s and year_s):
        return None
    if {day_s, month_s, year_s} & BS_PLACEHOLDERS:
        return None

    day_n = ascii_digits(day_s)
    year_n = ascii_digits(year_s)
    month_n = NE_MONTHS.get(month_s)
    if month_n is None or not day_n.isdigit() or not year_n.isdigit():
        return None
    return f"{int(year_n):04d}-{month_n:02d}-{int(day_n):02d}"


def parse_event(value) -> int | None:
    """`5th`/`6th` -> 5/6.  `MSS`, `MSS-HP`, blank, 0 carry no round number."""
    text = norm(value)
    if not text:
        return None
    match = re.match(r"(\d+)\s*(?:st|nd|rd|th)?$", text, flags=re.I)
    return int(match.group(1)) if match else None


def clean_name(value) -> str | None:
    """Normalise the facility name typed into the workbook's Summary Page.

    Different assessors leave different label prefixes in the cell
    (`Name Of Institution- `, `Health Post Name: `) and abbreviate the facility
    type, so names are unified here rather than corrected file by file.
    """
    text = norm(value)
    if not text:
        return None
    text = re.sub(
        r"^\s*(?:name\s*of\s*(?:the\s*)?institution|health\s*post\s*name|institution\s*name)"
        r"\s*[-:]\s*", "", text, flags=re.I)
    # "Diding HP" and "Bala Health Post" should not sit side by side in a list.
    text = re.sub(r"\bH\.?\s?P\.?\b", "Health Post", text, flags=re.I)
    text = re.sub(r"\s+", " ", text).strip()
    return " ".join(w.capitalize() if w.islower() or w.isupper() else w
                    for w in text.split())


def read_action_plan(workbook) -> list[dict]:
    """Prioritised gaps and the actions planned against them.

    Only rows with an actual action step are kept; the sheet lists every
    standard, but staff fill in the action columns only where work is needed.
    """
    if "Action Plan" not in workbook.sheetnames:
        return []
    sheet = workbook["Action Plan"]
    actions = []
    for row in range(8, sheet.max_row + 1):
        action = norm(sheet.cell(row, 5).value)
        if not action:
            continue
        actions.append({
            "code": ascii_digits(norm(sheet.cell(row, 3).value)),
            "gap": norm(sheet.cell(row, 4).value),
            "action": action,
            "responsible": norm(sheet.cell(row, 6).value),
            "timeframe": norm(sheet.cell(row, 7).value),
            "cost": norm(sheet.cell(row, 8).value),
        })
    return actions


def read_summary_rollups(sheet) -> tuple[dict, dict]:
    """Authoritative per-area and per-section figures, as Excel computed them.

    Area rows carry a dotted code in column A; section totals sit in the rows
    labelled `खण्ड N :`. Areas are NOT in numeric order in this sheet
    (2.4 precedes 2.3), so everything is keyed by code, never by position.
    """
    areas: dict[str, dict] = {}
    sections: dict[str, dict] = {}

    for row in range(12, 46):
        label = norm(sheet.cell(row, 1).value)
        if not label:
            continue
        total_max = sheet.cell(row, 4).value
        obtained = sheet.cell(row, 5).value
        if not isinstance(total_max, (int, float)) or not isinstance(obtained, (int, float)):
            continue

        if is_code(label):
            areas[ascii_digits(label)] = {
                "obtained": round(float(obtained), 4),
                "max": round(float(total_max), 4),
            }
        else:
            match = re.search(r"खण्ड\s*([०-९\d]+)", label)
            if match:
                sections[ascii_digits(match.group(1))] = {
                    "obtained": round(float(obtained), 4),
                    "max": round(float(total_max), 4),
                }
    return areas, sections


def weighted_score(sections: dict[str, dict]) -> float | None:
    """The official composite: 0.2*SectionI% + 0.6*SectionII% + 0.2*SectionIII%."""
    total = 0.0
    for section_id, weight in SECTION_WEIGHTS.items():
        entry = sections.get(section_id)
        if not entry or not entry["max"]:
            return None
        total += weight * (entry["obtained"] / entry["max"])
    return round(total * 100, 4)


def parse_facility(path: Path, municipality: str, standards: list[dict]) -> dict:
    workbook = openpyxl.load_workbook(path, data_only=True)
    summary = workbook["Summary Page"]

    _, own_standards = parse_standards_sheet(workbook["Standards"])
    own_codes = [s["key"] for s in own_standards]
    if own_codes != [s["key"] for s in standards]:
        raise SystemExit(
            f"{path.name}: its Standards sheet does not match the reference "
            f"template ({len(own_codes)} standards vs {len(standards)}). "
            f"Rebuild the taxonomy from this file or exclude it."
        )

    name = clean_name(summary["B3"].value) or path.stem
    area_rollups, section_rollups = read_summary_rollups(summary)
    scores = {s["key"]: s["score"] for s in own_standards}

    # The three separate BS cells are the intended source; fall back to a BS date
    # written into the AD cell, which several workbooks do.
    date_ad, date_bs_from_ad = parse_written_date(summary["B4"].value)
    date_bs = parse_bs_date(summary["D4"].value, summary["E4"].value,
                            summary["F4"].value) or date_bs_from_ad

    facility = {
        "id": slugify(name),
        "name": name,
        "municipality": municipality,
        "province": norm(summary["B2"].value),
        "date_ad": date_ad,
        "date_bs": date_bs,
        "event": parse_event(summary["B6"].value),
        "event_label": norm(summary["B6"].value),
        "assessor": norm(summary["B8"].value),
        "reported_score": (round(float(summary["C45"].value), 4)
                           if isinstance(summary["C45"].value, (int, float)) else None),
        "score": weighted_score(section_rollups),
        "sections": section_rollups,
        "areas": area_rollups,
        "scores": scores,
        "actions": read_action_plan(workbook),
        "source_file": f"{path.parent.name}/{path.name}",
    }
    workbook.close()
    return facility


# --------------------------------------------------------------------------
# verification
# --------------------------------------------------------------------------

def verify(facility: dict, standards: list[dict]) -> list[str]:
    """Cross-check our standard-level mapping against Excel's own totals.

    This is the safety net for the whole pipeline: if the `Std_*` columns ever
    stop lining up with the taxonomy, per-area sums stop matching the
    Summary Page and we hear about it instead of publishing wrong numbers.
    """
    problems: list[str] = []
    by_area: dict[str, int] = {}
    for standard in standards:
        value = facility["scores"].get(standard["key"])
        if value:
            by_area[standard["area"]] = by_area.get(standard["area"], 0) + value

    for area_id, reported in facility["areas"].items():
        computed = by_area.get(area_id, 0)
        if abs(computed - reported["obtained"]) > 0.01:
            problems.append(
                f"area {area_id}: standards sum to {computed}, "
                f"Summary Page says {reported['obtained']}"
            )

    if facility["reported_score"] is not None and facility["score"] is not None:
        if abs(facility["reported_score"] - facility["score"]) > 0.01:
            problems.append(
                f"overall: recomputed {facility['score']}, "
                f"workbook says {facility['reported_score']}"
            )
    return problems


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------

def write_standalone(site: Path) -> Path | None:
    """Inline the CSS, data and script into one portable HTML file.

    Useful for handing the dashboard to someone as a single attachment, and for
    a CMS that accepts an uploaded page but cannot host a folder of assets.
    """
    index = site / "index.html"
    if not index.exists():
        return None

    html = index.read_text(encoding="utf-8")
    parts = {
        '<link rel="stylesheet" href="assets/style.css">':
            "<style>\n{}\n</style>".format((site / "assets" / "style.css").read_text(encoding="utf-8")),
        '<script src="data/bundle.js"></script>':
            "<script>\n{}\n</script>".format((site / "data" / "bundle.js").read_text(encoding="utf-8")),
        '<script src="assets/app.js"></script>':
            "<script>\n{}\n</script>".format((site / "assets" / "app.js").read_text(encoding="utf-8")),
    }
    for tag, inline in parts.items():
        if tag not in html:
            return None
        # A literal `</script>` inside inlined JS would close the tag early.
        html = html.replace(tag, inline.replace("</script>", "<\\/script>"))

    out = site / "standalone.html"
    out.write_text(html, encoding="utf-8")
    return out


def discover(root: Path, municipality_fixes: dict[str, str] | None = None) -> list[tuple[Path, str]]:
    """Find `<MUNICIPALITY> MSS/*.xlsx`, ignoring Excel lock files.

    The municipality is taken from the folder name, since the workbooks
    themselves never record it. `municipality_fixes` (from overrides.json)
    corrects folders that are misnamed — see the note there about CHICHILA/Silichong.
    """
    fixes = municipality_fixes or {}
    found = []
    for folder in sorted(p for p in root.iterdir() if p.is_dir()):
        if folder.name == "mss-dashboard":
            continue
        municipality = fixes.get(folder.name) or re.sub(
            r"\s*MSS\s*$", "", folder.name, flags=re.I).title()
        for path in sorted(folder.glob("*.xlsx")):
            if path.name.startswith("~$"):
                continue
            found.append((path, municipality))
    return found


def main() -> int:
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=here.parent.parent,
                        help="folder containing the '<NAME> MSS' directories")
    # The site lives in docs/ because GitHub Pages only serves a branch from
    # the repo root or from /docs — no other folder is accepted.
    parser.add_argument("--out", type=Path, default=here.parent / "docs" / "data" / "mss.json")
    parser.add_argument("--overrides", type=Path, default=here / "overrides.json")
    parser.add_argument("--verify", action="store_true",
                        help="cross-check against Summary Page totals; exit 1 on drift")
    args = parser.parse_args()

    overrides = {}
    if args.overrides.exists():
        overrides = json.loads(args.overrides.read_text(encoding="utf-8"))

    sources = discover(args.root, overrides.get("municipalities"))
    if not sources:
        sys.exit(f"No MSS workbooks found under {args.root}")

    reference = sources[0][0]
    areas, standards = build_taxonomy(reference)
    print(f"Taxonomy: {len(areas)} areas, {len(standards)} standards, "
          f"{sum(s['max'] or 0 for s in standards)} points (from {reference.name})")

    facilities = []
    failures = 0
    name_fixes = overrides.get("facility_names", {})

    for path, municipality in sources:
        facility = parse_facility(path, municipality, standards)
        key = f"{path.parent.name}/{path.name}"
        if key in name_fixes:
            facility["name"] = name_fixes[key]
            facility["id"] = slugify(name_fixes[key])

        problems = verify(facility, standards)
        status = "ok" if not problems else f"{len(problems)} MISMATCH"
        print(f"  {facility['name']:<34} {municipality:<10} "
              f"{facility['score']:>6.2f}%  {status}")
        for problem in problems:
            print(f"      ! {problem}")
            failures += 1
        facilities.append(facility)

    duplicates = {f["id"] for f in facilities if
                  sum(1 for g in facilities if g["id"] == f["id"]) > 1}
    if duplicates:
        print(f"  ! duplicate facility ids: {sorted(duplicates)}")
        failures += 1

    # Override keys embed the folder name, so renaming a source folder silently
    # disables them and names quietly revert. Say so instead of publishing it.
    seen_keys = {f"{p.parent.name}/{p.name}" for p, _ in sources}
    seen_folders = {p.parent.name for p, _ in sources}
    for key in name_fixes:
        if key not in seen_keys:
            print(f"  ! override for a file that no longer exists: {key}")
            failures += 1
    for folder in overrides.get("municipalities", {}):
        if folder not in seen_folders:
            print(f"  ! municipality override for a missing folder: {folder}")
            failures += 1

    facilities.sort(key=lambda f: (-(f["score"] or 0), f["name"]))

    payload = {
        "meta": {
            "generated": dt.datetime.now().strftime("%Y-%m-%d"),
            "template": "HP MSS Tool 2076",
            "facility_count": len(facilities),
            "standard_count": len(standards),
            "section_weights": SECTION_WEIGHTS,
            "municipalities": sorted({f["municipality"] for f in facilities}),
        },
        "sections": [
            {"id": "1", "name_ne": "सुशासन र व्यवस्थापन"},
            {"id": "2", "name_ne": "क्लिनिकल सेवा व्यवस्थापन"},
            {"id": "3", "name_ne": "सहयोगी सेवा व्यवस्थापन"},
        ],
        "areas": areas,
        "standards": standards,
        "facilities": facilities,
    }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=False) + "\n",
        encoding="utf-8",
    )
    print(f"\nWrote {args.out} ({args.out.stat().st_size / 1024:.0f} KB)")

    # The page loads this bundle as a plain <script>, not via fetch(), so it
    # works from file:// as well as over HTTP. mss.json above stays as the
    # reusable plain-data export. i18n.json and std_en.json remain the
    # hand-edited sources and are merged in here at build time.
    def load_sidecar(name: str) -> dict:
        path = args.out.parent / name
        if not path.exists():
            return {}
        content = json.loads(path.read_text(encoding="utf-8"))
        return {k: v for k, v in content.items() if not k.startswith("_")}

    bundle = args.out.parent / "bundle.js"
    bundle.write_text(
        "/* Generated by tools/build_data.py — do not edit. */\n"
        "window.MSS = " + json.dumps({
            "data": payload,
            "i18n": load_sidecar("i18n.json"),
            "std_en": load_sidecar("std_en.json"),
        }, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    print(f"Wrote {bundle} ({bundle.stat().st_size / 1024:.0f} KB)")

    standalone = write_standalone(args.out.parent.parent)
    if standalone:
        print(f"Wrote {standalone} ({standalone.stat().st_size / 1024:.0f} KB)")

    if failures:
        print(f"FAILED: {failures} verification problem(s)")
        return 1 if args.verify else 0
    print("All facilities reconcile with their Summary Page totals.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
