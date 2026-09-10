# MSS Dashboard — Health Office, Sankhuwasabha

A bilingual (नेपाली / English) web dashboard for the **Minimum Service Standard**
assessments of health posts. It reads the MSS Excel workbooks in the folders
beside this one and publishes them as a static site — no server, no database.

Currently covering **18 facilities** across five municipalities — Chainpur,
Chichila, Silichong, Panchkhapan and Makalu.

---

## Quick start

```bash
pip install -r tools/requirements.txt
python tools/build_data.py --verify
```

Then open `docs/index.html` (or `docs/standalone.html`) in a browser. Nothing
needs to be served — but if you prefer:

```bash
cd docs && python -m http.server 8000     # http://localhost:8000
```

## Adding a new municipality or facility

1. Put the workbooks in a folder named for the municipality, alongside
   `CHAINPUR MSS/`, `Panchkhapan/`, `makalu/` and the rest. A trailing ` MSS` in
   the folder name is stripped and case is normalised, so `SILINGCHONG MSS` and
   `makalu` both work.
2. Re-run `python tools/build_data.py --verify`.

No code changes needed — the municipality is taken from the folder name and the
facility name from each workbook's Summary Page. `--verify` will tell you
immediately if a workbook does not reconcile.

A workbook that leaves a scored row's max-score cell blank (four of the Makalu
2nd-round files do this on standard 2.1.4.1) is still parsed correctly — the
authoritative max comes from the reference taxonomy.

**Naming, and why `tools/overrides.json` exists.** Folder names and the names
typed into the workbooks are not always the published form. Two corrections are
active today: the `SILINGCHONG MSS` folder publishes as **Silichong** (the
romanization used by the municipality's own site, silichongmun.gov.np), and seven
facilities are renamed from what their Summary Page says — four of the five Makalu
workbooks were copied from one file and never had their name cell (B3) updated, so
the real facility is taken from the assessor column instead. Put such fixes in
`overrides.json` rather than renaming source folders or editing workbooks —
**note that the override keys include the folder name, so renaming a source folder
silently disables its overrides.** If a name looks wrong after a rename, check
there first.

## Layout

```
tools/build_data.py     the converter — the only thing that reads Excel
tools/overrides.json    hand-fixes for facility names (survives re-runs)
docs/index.html         the page
docs/assets/            style.css, app.js
docs/data/mss.json      GENERATED — plain data export, for reuse
docs/data/bundle.js     GENERATED — what the page actually loads
docs/standalone.html    GENERATED — the whole dashboard as one file
docs/data/i18n.json     EDIT THIS — UI strings, section and area names
docs/data/std_en.json   EDIT THIS — English text for individual standards
```

Files marked GENERATED are overwritten on every build — don't hand-edit them.

---

## How the numbers work

The overall MSS score is **not** a simple total. It is a weighted composite,
taken from the workbook's own formula (`Summary Page!C45`):

```
MSS % = (0.2 × Section I %) + (0.6 × Section II %) + (0.2 × Section III %)
```

Clinical services (Section II) carry 60% of the weight.

**Scores are read from the `Standards` sheet, column D** — the sheet the official
Summary Page totals are computed from. The workbooks also contain a hidden flat
`DataSheet_Extract` sheet that looks like an easier source, but it is a secondary
mirror and is unreliable in practice: it holds `#REF!` errors in the Sisuwakhola
file and stale values that contradict the Standards sheet in the Kharang and Bala
files. Reading the authoritative sheet is why every facility reconciles exactly.

### Verification

`--verify` recomputes each area total from the individual standards and compares
it against the workbook's own Summary Page figure, then recomputes the weighted
overall score and compares it against `C45`. Any drift exits non-zero. Run it
after every data change — it is the safety net against a template change
silently shifting scores.

---

## Reading the dashboard — caveats worth knowing

- **Scores are always published exactly as recorded in the workbooks.** The
  dashboard never adjusts, normalises or recalculates a facility's MSS score, and
  it must not start doing so. The only figure shown is the official one from
  `Summary Page!C45`, which the build verifies against.

- **A `0` for Laboratory (2.6) or Birthing Centre (2.5) may mean the facility does
  not offer that service.** This is the MSS template's own framing — area 2.6 reads
  *(प्रयोगशाला भएका संस्थाको लागि)*, "for institutions that have a laboratory", and
  2.5 is marked `**`. Nine of the eighteen facilities score 0/28 on Laboratory
  (Sisuwakhola, Pawakhola, Lingling, Mangtewa, Thange, Nundhaki, Yaphu, Banesor,
  Siddhapokhari); none score 0 on Birthing Centre.
  The dashboard reproduces that marking (an asterisk on the area, plus a footnote
  quoting the template) and otherwise displays the number as recorded. Nothing is
  reordered or re-weighted on account of it. Which areas carry the marking is set
  by `conditional_areas` in `docs/data/i18n.json`.

- **Not every standard was assessed everywhere.** Blank cells are kept as
  "not recorded" (`–`) rather than counted as zero, and the count is shown on each
  facility page. Siddhapokhari has 41, Thange 32 and Mangtewa 20.
- **Assessment dates and rounds are inconsistent in the source files.** Some
  workbooks record `5th`/`6th`, others just `MSS`; some date cells are blank or
  hold the placeholder `दिन महिना साल`. Missing values are shown as missing, never
  guessed.
- **The maximum possible score varies slightly by workbook** (427–429), because
  a few files differ in which standards carry a max score.

## Translation status

The source workbooks are in Nepali only. The dashboard is fully bilingual:
3 section names, all 24 area names and **all 373 individual standard statements**
have English text.

> **These are working translations for readability, not an official Government of
> Nepal English edition of the MSS tool.** They were produced from the Nepali
> source to make the dashboard usable in English. Where an English wording matters
> for reporting, procurement or anything legal, check it against the Nepali — which
> the dashboard always shows in Nepali mode. Corrections are welcome and cheap to
> make.

Translations live in `docs/data/std_en.json`, keyed by the standard's code. Edit
and re-run the build — no code changes needed:

```json
{ "1.1.1": "An HFOMC has been formed per Ministry guidelines." }
```

The fallback mechanism is still in place: any standard missing from that file
renders its Nepali text marked *(not yet translated)*. That is what will happen to
new standards if the MSS template is ever revised, so a template change degrades
gracefully instead of showing blanks.

### How they were checked

Every wording that required interpretation rather than a direct rendering was
verified against the workbook's own **sub-area (उपक्षेत्र) headings** in column A of
the `Standards` sheet — an independent source of context within the same file.
All of them were confirmed, e.g. `3.7.3` (mercury device replacement) sits under
बिरामीको सुरक्षा *patient safety*, `3.3.5` under क्लोरिन झोलको व्यवस्थापन *management of
chlorine solution*, and `2.4.6.1`–`.7` under कार्यक्रमको लागि औषधी र उपकरणको उपलब्धता
*availability of programme medicines and supplies*.

**Not yet cross-checked against the official English edition.** The MoHP and DoHS
copies of the official tool were unreachable when this was written (404 / connection
refused). When they are back up, these are the documents to align terminology with:

- `https://mohp.gov.np/attachments/article/531/HP MSS Tool Final 2076.pdf`
- `https://mohp.gov.np/attachments/article/531/HP MSS Assessment Sheet 2076 (1).pdf`
- `http://nssd.dohs.gov.np/mapdanda/MSS_HealthPost.pdf`

A few notes on choices made:

- Repeated infection-prevention items (masks and gloves, colour-coded bins,
  handwashing, needle cutter, chlorine solution) are translated identically
  everywhere they appear, so they group and compare cleanly.
- Items that are bare disease names in the source (`2.4.6.1` "कुष्ठरोग") are given
  their parent heading's context — "Leprosy — programme medicines and supplies
  available year-round" — since the name alone is meaningless out of context.
- Annex cross-references are kept (e.g. "See Annex 2.1b"), because assessors use
  them against the printed tool.
- `1.5.3.2` contains a stray Excel formula fragment in the source
  (`प्र+A89:E99मुखले`); the English renders the intended meaning.

---

## Publishing

### GitHub Pages

```bash
cd mss-dashboard
git init && git add . && git commit -m "MSS dashboard"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

In the repo: **Settings → Pages → Source: `main`, folder `/docs`**.

### Linking from ho.sankhuwasabha.koshi.gov.np

That site runs on **GIWMS**, the centrally-managed government portal, which does
not host custom applications. Two workable routes:

1. **Link out** — add a menu item or content link pointing at the GitHub Pages
   URL. Simplest and most reliable.
2. **Embed** — if the page builder accepts a custom HTML block, embed the
   Pages URL in an `<iframe>`. `docs/standalone.html` is a single self-contained
   file if an upload is easier than an iframe.

## Design notes

The chart colors are not arbitrary — the categorical palette (sections I/II/III)
and the sequential blue ramp were validated for colorblind separation, contrast
and lightness banding in both light and dark themes. Section bars carry visible
percentage labels because the aqua slot sits below 3:1 contrast on the light
surface, so color alone is not allowed to carry meaning. Pass/fail states use a
reserved status palette and always pair color with an icon and a text label.
If you change `--series-*` or `--seq-*` in `style.css`, re-validate rather than
picking by eye.
