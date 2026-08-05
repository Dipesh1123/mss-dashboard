/* MSS dashboard — Health Office, Sankhuwasabha.
 *
 * Reads window.MSS, produced by tools/build_data.py (data/bundle.js). Loading a
 * script rather than fetching JSON keeps the page working from file:// as well
 * as over HTTP, which matters because it may end up embedded rather than hosted.
 */
(function () {
  "use strict";

  var MSS = window.MSS;
  var app = document.getElementById("app");

  if (!MSS || !MSS.data) {
    app.innerHTML = '<p class="empty">Could not load data/bundle.js. ' +
      "Run <code>python tools/build_data.py</code> to generate it.</p>";
    return;
  }

  var data = MSS.data;
  var i18n = MSS.i18n || { ui: { ne: {}, en: {} }, areas: {}, sections: {} };
  var stdEn = MSS.std_en || {};

  var state = {
    lang: localStorage.getItem("mss-lang") || "ne",
    muni: "",
    // Audience is district health staff asking "what do we fix?", so the
    // facility view opens on the gaps. Untick to see all 373 standards.
    unmetOnly: true,
    query: "",
    tables: {}
  };

  // Areas the MSS tool applies only to facilities that offer the service.
  var CONDITIONAL = (i18n.conditional_areas || []).reduce(function (set, id) {
    set[id] = true; return set;
  }, {});

  // Sequential blue ramp — magnitude, light->dark. Buckets rather than a
  // continuous scale so the same score always reads as the same step.
  var RAMP = [
    { max: 20, bg: "#cde2fb", fg: "#0b0b0b" },
    { max: 35, bg: "#9ec5f4", fg: "#0b0b0b" },
    { max: 50, bg: "#6da7ec", fg: "#0b0b0b" },
    { max: 65, bg: "#3987e5", fg: "#ffffff" },
    { max: 75, bg: "#256abf", fg: "#ffffff" },
    { max: 85, bg: "#184f95", fg: "#ffffff" },
    { max: 101, bg: "#0d366b", fg: "#ffffff" }
  ];
  var SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

  function ramp(pct) {
    for (var i = 0; i < RAMP.length; i++) if (pct < RAMP[i].max) return RAMP[i];
    return RAMP[RAMP.length - 1];
  }

  // ---------- helpers ----------

  function t(key) {
    var pack = (i18n.ui && i18n.ui[state.lang]) || {};
    return pack[key] !== undefined ? pack[key] : key;
  }

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pct(obtained, max) {
    return max ? (obtained / max) * 100 : 0;
  }

  function fmt(value, digits) {
    if (value === null || value === undefined) return "–";
    return value.toFixed(digits === undefined ? 1 : digits);
  }

  /* Nepali is the source language, so English falls back to it rather than
     showing a blank. The fallback is marked so nobody mistakes untranslated
     Nepali for an official English rendering. */
  function areaName(area) {
    if (state.lang === "ne") return area.name_ne || area.id;
    var entry = i18n.areas && i18n.areas[area.id];
    return (entry && entry.en) || area.name_ne || area.id;
  }

  function sectionName(id) {
    var entry = i18n.sections && i18n.sections[id];
    if (entry && entry[state.lang]) return entry[state.lang];
    var found = (data.sections || []).filter(function (s) { return s.id === id; })[0];
    return (found && found.name_ne) || id;
  }

  function standardText(std) {
    if (state.lang === "ne") return { text: std.text_ne || "", translated: true };
    var en = stdEn[std.key] || stdEn[std.code];
    if (en) return { text: en, translated: true };
    return { text: std.text_ne || "", translated: false };
  }

  function facilities() {
    if (!state.muni) return data.facilities;
    return data.facilities.filter(function (f) { return f.municipality === state.muni; });
  }

  function byId(id) {
    return data.facilities.filter(function (f) { return f.id === id; })[0];
  }

  function areaById(id) {
    return (data.areas || []).filter(function (a) { return a.id === id; })[0];
  }

  function facilityDate(f) {
    if (state.lang === "ne" && f.date_bs) return f.date_bs + " BS";
    return f.date_ad || (f.date_bs ? f.date_bs + " BS" : null);
  }

  function band(score) {
    var bands = i18n.bands || [];
    for (var i = 0; i < bands.length; i++) {
      if (score < bands[i].max) return bands[i];
    }
    return bands[bands.length - 1] || null;
  }

  function bandLabel(score) {
    var b = band(score);
    return b ? (b[state.lang] || b.en || "") : "";
  }

  /* An unscored standard is not the same as a failed one. Facilities differ a
     lot here (Siddhapokhari has 41 blanks), so it has to be visible. */
  function unrecordedCount(f) {
    var n = 0;
    (data.standards || []).forEach(function (s) {
      var v = (f.scores || {})[s.key];
      if (v === null || v === undefined) n += 1;
    });
    return n;
  }


  // ---------- shared fragments ----------

  function meter(value) {
    return '<span class="meter"><i style="width:' +
      Math.max(0, Math.min(100, value)).toFixed(1) + '%"></i></span>';
  }

  function tableToggle(id) {
    var open = !!state.tables[id];
    return '<button type="button" data-table="' + id + '">' +
      t(open ? "hideTable" : "showTable") + "</button>";
  }

  // ---------- overview ----------

  function kpis(list) {
    var avg = list.length
      ? list.reduce(function (sum, f) { return sum + (f.score || 0); }, 0) / list.length
      : 0;

    // Weakest section = lowest mean section percentage across the selection.
    var totals = {};
    list.forEach(function (f) {
      Object.keys(f.sections || {}).forEach(function (id) {
        var s = f.sections[id];
        if (!totals[id]) totals[id] = { sum: 0, n: 0 };
        totals[id].sum += pct(s.obtained, s.max);
        totals[id].n += 1;
      });
    });
    var weakest = null;
    Object.keys(totals).forEach(function (id) {
      var mean = totals[id].sum / totals[id].n;
      if (!weakest || mean < weakest.mean) weakest = { id: id, mean: mean };
    });

    var munis = {};
    list.forEach(function (f) { munis[f.municipality] = 1; });

    return '<section class="kpis">' +
      '<div class="kpi"><div class="label">' + t("facilities") + "</div>" +
        '<div class="value">' + list.length + "</div></div>" +
      '<div class="kpi"><div class="label">' + t("avgScore") + "</div>" +
        '<div class="value">' + fmt(avg) + '<span style="font-size:1rem">%</span></div>' +
        '<div class="sub">' + t("weighting") + "</div></div>" +
      '<div class="kpi"><div class="label">' + t("municipalities") + "</div>" +
        '<div class="value">' + Object.keys(munis).length + "</div></div>" +
      '<div class="kpi"><div class="label">' + t("weakestSection") + "</div>" +
        '<div class="value sm">' + (weakest ? esc(sectionName(weakest.id)) : "–") + "</div>" +
        '<div class="sub">' + (weakest ? fmt(weakest.mean) + "%" : "") + "</div></div>" +
      "</section>";
  }

  /* Compact key rather than an explainer: the audience is district health staff
     who know MSS, but still need the band boundaries and the colour scale. */
  function howToRead(list) {
    var bands = (i18n.bands || []).map(function (b, i) {
      var low = i === 0 ? 0 : i18n.bands[i - 1].max;
      var mid = (low + Math.min(b.max, 100)) / 2;
      return '<span><i class="swatch" style="background:' + ramp(mid).bg + '"></i>' +
        low + "–" + Math.min(b.max, 100) + "% " +
        esc(b[state.lang] || b.en) + " <span class=\"tag\">(" +
        t("score") + " " + b.point + ")</span></span>";
    }).join("");

    var dates = list.map(function (f) { return f.date_ad; })
      .filter(Boolean).sort();
    var span = dates.length
      ? t("assessedRange") + " " + dates[0] + " → " + dates[dates.length - 1]
      : "";

    var gaps = list.filter(function (f) { return unrecordedCount(f) > 0; })
      .map(function (f) {
        return esc(f.name) + " (" + unrecordedCount(f) + ")";
      });

    var notes = [t("comparabilityNote")];
    if (span) notes.push(span + ".");
    if (gaps.length) notes.push(t("unrecorded") + ": " + gaps.join(", ") + ".");

    return '<section class="card"><h2>' + t("howToRead") + "</h2>" +
      '<div class="legend bands">' + bands + "</div>" +
      '<p class="hint" style="margin:0.6rem 0 0">' + t("bandNote") + " · " +
        t("weighting") + "</p>" +
      '<p class="hint" style="margin:0.35rem 0 0">' + notes.join(" ") + "</p>" +
      "</section>";
  }

  function ranking(list) {
    var rows = list.map(function (f) {
      var score = f.score || 0;
      var step = ramp(score);
      return '<button type="button" class="rank-row" data-go="' + esc(f.id) + '" ' +
        'title="' + esc(f.name) + " — " + fmt(score) + '%">' +
        '<span class="rank-name">' + esc(f.name) +
          ' <span class="muni">' + esc(f.municipality) + "</span></span>" +
        '<span class="rank-track"><span class="rank-fill" style="width:' +
          score.toFixed(1) + "%;background:" + step.bg + '"></span></span>' +
        '<span class="rank-val">' + fmt(score) + "%</span>" +
        '<span class="chev" aria-hidden="true">›</span>' +
        "</button>";
    }).join("");

    var table = "";
    if (state.tables.rank) {
      table = '<div class="table-scroll"><table class="data"><thead><tr>' +
        "<th>" + t("facilities") + "</th><th>" + t("municipalities") + "</th>" +
        "<th>" + t("assessmentDate") + "</th>" +
        '<th class="num">' + t("overallScore") + "</th></tr></thead><tbody>" +
        list.map(function (f) {
          return "<tr><td>" + esc(f.name) + "</td><td>" + esc(f.municipality) + "</td>" +
            "<td>" + esc(facilityDate(f) || "–") + "</td>" +
            '<td class="num">' + fmt(f.score) + "%</td></tr>";
        }).join("") + "</tbody></table></div>";
    }

    return '<section class="card"><h2>' + t("ranking") + "</h2>" +
      '<p class="hint">' + t("weighting") + " &nbsp; " + tableToggle("rank") + "</p>" +
      '<div class="rank">' + rows + "</div>" + table + "</section>";
  }

  function sectionCompare(list) {
    var ids = (data.sections || []).map(function (s) { return s.id; });

    var legend = '<div class="legend">' + ids.map(function (id, i) {
      return '<span><i class="swatch" style="background:' + SERIES[i] + '"></i>' +
        esc(sectionName(id)) + "</span>";
    }).join("") + "</div>";

    var rows = list.map(function (f) {
      var bars = ids.map(function (id, i) {
        var s = (f.sections || {})[id];
        var value = s ? pct(s.obtained, s.max) : 0;
        // Direct labels on every bar: the aqua slot sits below 3:1 on the light
        // surface, so the relief rule requires visible values, not color alone.
        return '<span class="sect-bar" style="width:' + Math.max(value, 12).toFixed(1) +
          "%;background:" + SERIES[i] + '" title="' + esc(sectionName(id)) + " — " +
          fmt(value) + '%">' + fmt(value, 0) + "%</span>";
      }).join("");
      return '<div class="sect-row"><div class="rank-name">' + esc(f.name) + "</div>" +
        '<div class="sect-bars">' + bars + "</div></div>";
    }).join("");

    return '<section class="card"><h2>' + t("sectionCompare") + "</h2>" +
      legend + rows + "</section>";
  }

  function heatmap(list) {
    var areas = data.areas || [];

    var head = "<thead><tr><th></th>" + areas.map(function (a) {
      return "<th><span>" + esc(a.id + "  " + areaName(a)) +
        (CONDITIONAL[a.id] ? " *" : "") + "</span></th>";
    }).join("") + "</tr></thead>";

    var body = "<tbody>" + list.map(function (f) {
      var cells = areas.map(function (a) {
        var entry = (f.areas || {})[a.id];
        if (!entry || !entry.max) return '<td class="na" title="' + t("notRecorded") + '">–</td>';
        var value = pct(entry.obtained, entry.max);
        var tip = esc(f.name + " · " + a.id + " " + areaName(a)) + " — " +
          entry.obtained + "/" + entry.max + " (" + fmt(value) + "%)" +
          (CONDITIONAL[a.id] ? " — " + t("conditionalNote") : "");
        var step = ramp(value);
        return "<td " + 'style="background:' + step.bg + ";color:" + step.fg + '" ' +
          'title="' + tip + '">' + fmt(value, 0) + "</td>";
      }).join("");
      return "<tr><th>" + esc(f.name) + "</th>" + cells + "</tr>";
    }).join("") + "</tbody>";

    var star = areas.some(function (a) { return CONDITIONAL[a.id]; })
      ? '<p class="hint" style="margin:0.5rem 0 0">* ' + t("conditionalNote") + "</p>" : "";

    return '<section class="card"><h2>' + t("heatmap") + "</h2>" +
      '<p class="hint">' + t("scaleKey") + "</p>" +
      '<div class="heat-scroll"><table class="heat">' + head + body + "</table></div>" +
      star + "</section>";
  }

  /* Standards unmet at the most facilities. This view exists in none of the
     source workbooks and is the most directly actionable output here: it shows
     where a single district-wide fix would lift many facilities at once. */
  function commonGaps(list) {
    var counts = (data.standards || []).map(function (std) {
      var unmet = 0, scored = 0;
      list.forEach(function (f) {
        var value = (f.scores || {})[std.key];
        if (value === null || value === undefined) return;
        scored += 1;
        if (value < std.max) unmet += 1;
      });
      return { std: std, unmet: unmet, scored: scored };
    }).filter(function (row) { return row.unmet > 0; });

    counts.sort(function (a, b) {
      return b.unmet - a.unmet || a.std.code.localeCompare(b.std.code);
    });

    var top = counts.slice(0, 12);
    if (!top.length) return "";

    var rows = top.map(function (row) {
      var area = areaById(row.std.area);
      var label = standardText(row.std);
      var share = pct(row.unmet, row.scored);
      return "<tr><td>" + esc(row.std.code) + "</td>" +
        "<td>" + esc(label.text) +
          (label.translated ? "" : ' <span class="tag">(' + t("untranslated") + ")</span>") +
          '<br><span class="tag">' + esc(area ? area.id + " " + areaName(area) : "") + "</span></td>" +
        '<td class="num">' + row.unmet + " / " + row.scored + "</td>" +
        '<td style="min-width:110px">' + meter(share) + "</td></tr>";
    }).join("");

    return '<section class="card"><h2>' + t("commonGaps") + "</h2>" +
      '<p class="hint">' + t("commonGapsHint") + "</p>" +
      '<div class="table-scroll"><table class="data"><thead><tr>' +
      "<th>" + t("code") + "</th><th>" + t("standards") + "</th>" +
      '<th class="num">' + t("facilityCount") + "</th><th></th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div></section>";
  }

  function renderOverview() {
    var list = facilities();
    if (!list.length) return '<p class="empty">' + t("noResults") + "</p>";
    return kpis(list) + ranking(list) + howToRead(list) + sectionCompare(list) +
      heatmap(list) + commonGaps(list);
  }

  // ---------- facility detail ----------

  function statusOf(value, max) {
    if (value === null || value === undefined) return { cls: "none", icon: "–", label: t("notRecorded") };
    if (value >= max && max > 0) return { cls: "met", icon: "✓", label: t("met") };
    if (value > 0) return { cls: "partial", icon: "◐", label: t("partial") };
    return { cls: "unmet", icon: "✗", label: t("notMet") };
  }

  function standardsList(f) {
    var query = state.query.trim().toLowerCase();
    var out = "";
    var shown = 0;

    (data.areas || []).forEach(function (area) {
      var stds = (data.standards || []).filter(function (s) { return s.area === area.id; });
      var rows = "";

      stds.forEach(function (std) {
        var value = (f.scores || {})[std.key];
        var status = statusOf(value, std.max);
        if (state.unmetOnly && (status.cls === "met" || status.cls === "none")) return;

        var label = standardText(std);
        if (query && (label.text + " " + std.code + " " + std.text_ne).toLowerCase().indexOf(query) < 0) return;

        shown += 1;
        rows += '<div class="std ' + status.cls + '">' +
          '<span class="icon" aria-hidden="true">' + status.icon + "</span>" +
          '<span class="code">' + esc(std.code) + "</span>" +
          "<span>" + esc(label.text) +
            (label.translated ? "" : ' <span class="tag">(' + t("untranslated") + ")</span>") +
            '<span class="visually-hidden"> — ' + status.label + "</span></span>" +
          '<span class="pts">' + (value === null || value === undefined ? "–" : value) +
            " / " + std.max + "</span>" +
          "</div>";
      });

      if (!rows) return;
      var entry = (f.areas || {})[area.id];
      var value = entry ? pct(entry.obtained, entry.max) : 0;

      out += '<div class="area-block"><div class="area-head">' +
        "<h3>" + esc(area.id + "  " + areaName(area)) + "</h3>" +
        meter(value) +
        '<span class="pct">' + (entry ? entry.obtained + " / " + entry.max : "–") +
          " · " + fmt(value) + "%</span>" +
        (CONDITIONAL[area.id]
          ? '<span class="flag" title="' + t("conditionalNote") + '">*</span>' : "") +
        "</div>" + rows + "</div>";
    });

    if (!shown) return '<p class="empty">' + t("noResults") + "</p>";
    return out;
  }

  function actionPlan(f) {
    if (!f.actions || !f.actions.length) {
      return '<p class="empty">' + t("noActionPlan") + "</p>";
    }
    var rows = f.actions.map(function (a) {
      return "<tr><td>" + esc(a.code || "") + "</td>" +
        "<td>" + esc(a.gap || "") + "</td>" +
        "<td>" + esc(a.action || "") + "</td>" +
        "<td>" + esc(a.responsible || "") + "</td>" +
        "<td>" + esc(a.timeframe || "") + "</td></tr>";
    }).join("");
    return '<div class="table-scroll"><table class="data"><thead><tr>' +
      "<th>" + t("code") + "</th><th>" + t("gap") + "</th><th>" + t("action") + "</th>" +
      "<th>" + t("responsible") + "</th><th>" + t("timeframe") + "</th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>";
  }

  /* Weakest areas first — this is the "where do we start?" answer, and it is
     what a district health officer opens the page for. */
  function priorityAreas(f, limit) {
    var rows = (data.areas || []).map(function (area) {
      var entry = (f.areas || {})[area.id];
      if (!entry || !entry.max) return null;
      return {
        area: area,
        entry: entry,
        value: pct(entry.obtained, entry.max),
        conditional: !!CONDITIONAL[area.id]
      };
    }).filter(Boolean);

    // Strictly lowest score first. Conditional areas are marked but never
    // reordered — the ranking reflects the recorded numbers, nothing else.
    rows.sort(function (a, b) { return a.value - b.value; });

    var top = rows.slice(0, limit).map(function (r) {
      return "<tr><td>" + esc(r.area.id) + "</td>" +
        "<td>" + esc(areaName(r.area)) +
          (r.conditional ? ' <span class="flag" title="' + t("conditionalNote") +
            '">*</span>' : "") +
        "</td>" +
        '<td class="num">' + r.entry.obtained + " / " + r.entry.max + "</td>" +
        '<td class="num">' + fmt(r.value) + "%</td>" +
        '<td style="min-width:110px">' + meter(r.value) + "</td></tr>";
    }).join("");

    return '<section class="card"><h2>' + t("priorityAreas") + "</h2>" +
      '<p class="hint">' + t("priorityAreasHint") + "</p>" +
      '<div class="table-scroll"><table class="data"><thead><tr>' +
      "<th>" + t("code") + "</th><th>" + t("area") + "</th>" +
      '<th class="num">' + t("score") + '</th><th class="num">%</th><th></th>' +
      "</tr></thead><tbody>" + top + "</tbody></table></div></section>";
  }

  function renderFacility(id) {
    var f = byId(id);
    if (!f) return '<p class="empty">' + t("noResults") + "</p>";

    var ids = (data.sections || []).map(function (s) { return s.id; });
    var sectionRows = ids.map(function (sid, i) {
      var s = (f.sections || {})[sid];
      if (!s) return "";
      var value = pct(s.obtained, s.max);
      return '<div class="sect-row"><div class="rank-name">' + esc(sectionName(sid)) +
        ' <span class="muni">' + s.obtained + " / " + s.max + "</span></div>" +
        '<div class="sect-bars"><span class="sect-bar" style="width:' +
        Math.max(value, 12).toFixed(1) + "%;background:" + SERIES[i] + '">' +
        fmt(value, 0) + "%</span></div></div>";
    }).join("");

    var facts = [];
    var when = facilityDate(f);
    if (when) facts.push("<li>" + t("assessmentDate") + ": <b>" + esc(when) + "</b></li>");
    if (f.assessor) facts.push("<li>" + t("assessor") + ": <b>" + esc(f.assessor) + "</b></li>");
    if (f.event) facts.push("<li>" + t("event") + ": <b>" + esc(f.event) + "</b></li>");

    var blanks = unrecordedCount(f);
    var caveat = blanks
      ? '<p class="hint" style="margin:0.7rem 0 0">' + blanks + " " +
        t("unrecorded") + " " + t("ofStandards") + " " +
        (data.meta.standard_count) + ".</p>"
      : "";

    // Order follows what the reader needs: how bad, where, what to do about it,
    // and only then the full standard-by-standard detail.
    return '<button type="button" class="crumb" data-go="">← ' + t("back") + "</button>" +

      '<section class="card"><div class="detail-head"><div>' +
        "<h2>" + esc(f.name) + "</h2>" +
        '<p class="hint" style="margin:0">' + esc(f.municipality) + "</p>" +
        '<ul class="facts">' + facts.join("") + "</ul>" +
      '</div><div class="score"><div class="value">' + fmt(f.score) + "%</div>" +
        '<div class="label">' + t("overallScore") + "</div>" +
        '<div class="chip">' + esc(bandLabel(f.score || 0)) + "</div></div></div>" +
      '<div style="margin-top:1rem">' + sectionRows + "</div>" + caveat + "</section>" +

      priorityAreas(f, 6) +

      '<section class="card"><h2>' + t("actionPlan") + "</h2>" + actionPlan(f) + "</section>" +

      '<section class="card"><h2>' + t("allStandards") + "</h2>" +
      '<div class="filters">' +
        '<label class="check"><input type="checkbox" id="unmet"' +
          (state.unmetOnly ? " checked" : "") + "> " + t("failedOnly") + "</label>" +
        '<input type="search" id="q" placeholder="' + t("search") + '" value="' +
          esc(state.query) + '">' +
      "</div>" + standardsList(f) + "</section>";
  }

  // ---------- shell ----------

  function route() {
    var hash = location.hash.replace(/^#\/?/, "");
    if (hash.indexOf("f/") === 0) return { view: "facility", id: hash.slice(2) };
    return { view: "overview" };
  }

  function render() {
    var current = route();
    document.documentElement.lang = state.lang;

    document.querySelectorAll("[data-t]").forEach(function (node) {
      node.textContent = t(node.getAttribute("data-t"));
    });
    document.querySelectorAll("[data-lang]").forEach(function (node) {
      node.setAttribute("aria-pressed", String(node.getAttribute("data-lang") === state.lang));
    });

    var select = document.getElementById("muni");
    select.innerHTML = '<option value="">' + t("allMunicipalities") + "</option>" +
      (data.meta.municipalities || []).map(function (m) {
        return '<option value="' + esc(m) + '"' + (m === state.muni ? " selected" : "") +
          ">" + esc(m) + "</option>";
      }).join("");
    select.style.display = current.view === "facility" ? "none" : "";

    app.innerHTML = current.view === "facility"
      ? renderFacility(current.id)
      : renderOverview();

    document.getElementById("foot").textContent =
      t("sourceNote") + " · " + t("generated") + " " + data.meta.generated +
      " · " + data.meta.facility_count + " " + t("facilityCount") +
      " · " + data.meta.standard_count + " " + t("standards");
  }

  // Delegated so re-rendering never leaves stale listeners behind.
  document.addEventListener("click", function (event) {
    var go = event.target.closest("[data-go]");
    if (go) {
      var id = go.getAttribute("data-go");
      location.hash = id ? "#/f/" + id : "#/";
      window.scrollTo(0, 0);
      return;
    }
    var table = event.target.closest("[data-table]");
    if (table) {
      var key = table.getAttribute("data-table");
      state.tables[key] = !state.tables[key];
      render();
      return;
    }
    var lang = event.target.closest("[data-lang]");
    if (lang) {
      state.lang = lang.getAttribute("data-lang");
      localStorage.setItem("mss-lang", state.lang);
      render();
      return;
    }
    if (event.target.closest("#theme")) {
      var root = document.documentElement;
      var now = root.getAttribute("data-theme");
      var next = now === "dark" ? "light" : now === "light" ? "" : "dark";
      root.setAttribute("data-theme", next);
      localStorage.setItem("mss-theme", next);
    }
  });

  document.addEventListener("change", function (event) {
    if (event.target.id === "muni") { state.muni = event.target.value; render(); }
    if (event.target.id === "unmet") { state.unmetOnly = event.target.checked; render(); }
  });

  document.addEventListener("input", function (event) {
    if (event.target.id !== "q") return;
    state.query = event.target.value;
    var caret = event.target.selectionStart;
    render();
    var again = document.getElementById("q");
    if (again) { again.focus(); again.setSelectionRange(caret, caret); }
  });

  window.addEventListener("hashchange", render);

  document.documentElement.setAttribute("data-theme", localStorage.getItem("mss-theme") || "");
  render();
})();
