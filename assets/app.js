/* Renders the sheet snapshot (window.SHEET_DATA) into tabbed, responsive views.
 * Layout is inferred from row shapes so sheet edits don't need code changes:
 * row 0 = tab title, emoji/link rows = stat chips, plain short label rows = table headers,
 * lone-cell rows = section headings or notes, rows starting with "TOTAL" = table footer. */
(function () {
  "use strict";

  const data = window.SHEET_DATA;
  const view = document.getElementById("view");
  const tablist = document.getElementById("tablist");

  if (!data || !Array.isArray(data.tabs)) {
    view.innerHTML = '<p class="notice">Trip data failed to load. Run <code>python3 scripts/sync_sheet.py</code>.</p>';
    return;
  }

  document.getElementById("source-link").href =
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.sheetId)}/edit`;

  const EMOJI_START = /^(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic})\uFE0F?\s*/u;
  const CATEGORY = /^\[([^\]]+)\]\s*/;
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const PERCENT = /^(\d+(?:\.\d+)?)%$/;
  const dateFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const CONFIG = window.JAPAN27_CONFIG || {};

  /* ---------- helpers ---------- */

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of [].concat(children || [])) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const filled = (row) => row.filter((c) => c.v);
  const splitEmoji = (text) => {
    const m = text.match(EMOJI_START);
    return m ? { icon: m[0].trim(), text: text.slice(m[0].length) } : { icon: "", text };
  };

  function isHeaderRow(row) {
    const cells = filled(row);
    return cells.length >= 3 && cells.every((c) =>
      !EMOJI_START.test(c.v) && !c.v.includes("\n") && c.v.length < 40 && !/^total/i.test(c.v));
  }

  /* ---------- parsing ---------- */

  function parseTab(tab) {
    const rows = tab.rows;
    const head = splitEmoji(rows[0]?.[0]?.v || tab.title);
    const blocks = [];
    let table = null;

    const nextContentRow = (from) => rows.slice(from).find((r) => filled(r).length);

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const cells = filled(row);
      if (!cells.length) { table = null; continue; }

      if (table) {
        if (cells.length === 1 && row[0].v) {
          table = null;
        } else if (/^total/i.test(row[0].v)) {
          table.total = row;
          continue;
        } else {
          table.rows.push(row);
          continue;
        }
      }

      if (isHeaderRow(row)) {
        const width = row.reduce((w, c, idx) => (c.v ? idx + 1 : w), 0);
        table = { type: "table", headers: row.slice(0, width).map((c) => c.v), rows: [], total: null, heading: null };
        const prev = blocks[blocks.length - 1];
        if (prev && prev.type === "heading" && !prev.claimed) { prev.claimed = true; table.heading = prev.text; blocks.pop(); }
        blocks.push(table);
      } else if (cells.length === 1) {
        const text = cells[0].v;
        if (text.startsWith("💡")) blocks.push({ type: "note", text });
        else if (isHeaderRow(nextContentRow(i + 1) || [])) blocks.push({ type: "heading", text });
        else blocks.push({ type: "subtitle", text });
      } else {
        blocks.push({ type: "chips", cells });
      }
    }
    return { title: tab.title, heading: head.text, icon: head.icon, blocks };
  }

  function isGrouped(table) {
    if (table.rows.length < 6) return false;
    let repeats = 0;
    for (let i = 1; i < table.rows.length; i++) if (table.rows[i][0].v === table.rows[i - 1][0].v) repeats++;
    return repeats > table.rows.length / 2;
  }

  /* ---------- cell rendering ---------- */

  function renderLine(line) {
    if (ISO_DATE.test(line)) {
      const d = new Date(line + "T00:00:00Z");
      if (!Number.isNaN(d.getTime())) return el("time", { datetime: line, text: dateFmt.format(d) });
    }
    return document.createTextNode(line);
  }

  function cellCategory(cell) {
    const text = cell.v.replace(/^📍\s*/, "");
    const m = text.match(CATEGORY);
    return m ? m[1] : "";
  }

  function renderCell(cell, opts) {
    const options = opts || {};
    if (!cell || !cell.v) return el("span", { class: "muted", text: "—", "aria-label": "none" });

    const pct = cell.v.match(PERCENT);
    if (pct && options.bars) {
      return el("span", { class: "pct" }, [
        el("span", { class: "pct__bar", "aria-hidden": "true" }, el("span", { style: `width:${Math.min(100, parseFloat(pct[1]))}%` })),
        el("span", { class: "pct__val", text: cell.v }),
      ]);
    }

    let text = cell.v;
    const pinned = /^📍\s*/.test(text);
    text = text.replace(/^📍\s*/, "");
    const lines = text.split("\n");
    let badge = null;
    const cat = lines[0].match(CATEGORY);
    if (cat) {
      badge = el("span", { class: `badge badge--${slug(cat[1])}`, text: cat[1] });
      lines[0] = lines[0].slice(cat[0].length);
    }

    const frag = el("span", { class: "cell" });
    if (badge && !options.hideBadge) frag.append(badge);
    lines.forEach((line, idx) => {
      const cls = idx === 0 ? (lines.length > 1 ? "cell__main" : "cell__text") : "cell__sub";
      let content = renderLine(line.replace(/^📍\s*/, ""));
      if (idx === 0 && cell.href) {
        // Only the primary line is the link; pin + arrow stay inline so they wrap with the text.
        content = el("a", {
          class: "cell-link", href: cell.href, target: "_blank", rel: "noopener",
        }, [
          pinned && el("span", { class: "cell-link__pin", "aria-hidden": "true", text: "📍 " }),
          el("span", { class: "cell-link__text", text: line }),
          el("span", { class: "cell-link__icon", "aria-hidden": "true", text: " ↗" }),
          el("span", { class: "visually-hidden", text: " (opens in new tab)" }),
        ]);
      }
      const part = el("span", { class: cls }, content);
      if (idx > 0 && /^📍/.test(line)) part.classList.add("cell__sub--pin");
      frag.append(part);
    });
    return frag;
  }

  /* ---------- Google Maps place photos ---------- */

  // Photos are fetched in the visitor's browser (Google's terms don't allow storing them),
  // only for cards scrolled into view, a few at a time, and cached for the session.
  const googlePhotos = (() => {
    const key = CONFIG.googleMapsKey;
    const MAX_PARALLEL = 3;
    const queue = [];
    let active = 0;
    let warned = false;

    async function lookup(query) {
      const cacheKey = `gphoto:${query}`;
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) return JSON.parse(cached);
      const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.photos" },
        body: JSON.stringify({ textQuery: query, maxResultCount: 1, languageCode: "en" }),
      });
      if (!resp.ok) throw new Error(`Places search failed: HTTP ${resp.status}`);
      const photo = (await resp.json()).places?.[0]?.photos?.[0];
      const author = photo?.authorAttributions?.[0] || {};
      const result = photo ? { name: photo.name, author: author.displayName || "", authorUri: author.uri || "" } : null;
      sessionStorage.setItem(cacheKey, JSON.stringify(result));
      return result;
    }

    function apply(card, photo) {
      const src = `https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=640&key=${encodeURIComponent(key)}`;
      const probe = new Image();
      probe.onload = () => {
        // Swap only once the Google photo has loaded, so the Wikimedia photo stays on failure.
        let figure = card.querySelector(".card__photo");
        if (!figure) {
          figure = el("figure", { class: "card__photo" });
          card.prepend(figure);
          card.classList.add("card--photo");
        }
        const credit = `📷 ${photo.author ? `${photo.author} · ` : ""}Google Maps`;
        figure.replaceChildren(
          el("img", { src, alt: card.dataset.gquery, width: probe.naturalWidth, height: probe.naturalHeight, decoding: "async" }),
          el("figcaption", {}, photo.authorUri
            ? el("a", { href: photo.authorUri, target: "_blank", rel: "noopener", text: credit })
            : credit),
        );
      };
      probe.src = src;
    }

    function pump() {
      while (active < MAX_PARALLEL && queue.length) {
        const card = queue.shift();
        active++;
        lookup(card.dataset.gquery)
          .then((photo) => { if (photo) apply(card, photo); })
          .catch((err) => {
            if (!warned) { console.warn("Google Maps photos unavailable:", err.message); warned = true; }
          })
          .finally(() => { active--; pump(); });
      }
    }

    const observer = key && "IntersectionObserver" in window
      ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          queue.push(entry.target);
        }
        pump();
      }, { rootMargin: "300px 0px" })
      : null;

    return (root) => {
      if (!observer) return;
      root.querySelectorAll(".card[data-gquery]").forEach((card) => observer.observe(card));
    };
  })();

  /* ---------- block rendering ---------- */

  function renderPhoto(img, groupIdx) {
    if (!img || !/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(img.src)) return null;
    const credit = [img.artist, img.license].filter(Boolean).join(" · ") || "Wikimedia Commons";
    return el("figure", { class: "card__photo" }, [
      el("img", {
        src: img.src, alt: img.page, width: img.w, height: img.h, decoding: "async",
        loading: groupIdx === 0 ? "eager" : "lazy",
        onerror: (e) => e.currentTarget.closest("figure").remove(),
      }),
      el("figcaption", {}, img.file
        ? el("a", { href: img.file, target: "_blank", rel: "noopener", title: `Photo: ${img.page}`, text: `📷 ${credit}` })
        : `📷 ${credit}`),
    ]);
  }

  function renderChips(block) {
    return el("div", { class: "chips" }, block.cells.map((cell) => {
      const { icon, text } = splitEmoji(cell.v);
      const inner = [icon && el("span", { class: "chip__icon", "aria-hidden": "true", text: icon }), el("span", { text })];
      return cell.href
        ? el("a", { class: "chip chip--link", href: cell.href, target: "_blank", rel: "noopener" }, [...inner, el("span", { class: "chip__arrow", "aria-hidden": "true", text: "↗" })])
        : el("div", { class: "chip" }, inner);
    }));
  }

  function renderPlainTable(block) {
    const hasPct = block.rows.some((r) => r.some((c) => PERCENT.test(c.v)));
    const cols = block.headers.length;
    const tbl = el("table", { class: "data-table" }, [
      el("thead", {}, el("tr", {}, block.headers.map((h) => el("th", { scope: "col", text: h })))),
      el("tbody", {}, block.rows.map((row) =>
        el("tr", { class: row[0].img ? "has-photo" : null }, row.slice(0, cols).map((cell, idx) =>
          el(idx === 0 ? "th" : "td", { scope: idx === 0 ? "row" : null, "data-label": block.headers[idx] || "" },
            idx === 0 && cell.img ? el("div", { class: "row-head" }, [renderPhoto(cell.img, 0), renderCell(cell)]) : renderCell(cell, { bars: hasPct })))))),
      block.total && el("tfoot", {}, el("tr", {}, block.total.slice(0, cols).map((cell, idx) =>
        el(idx === 0 ? "th" : "td", { scope: idx === 0 ? "row" : null, "data-label": block.headers[idx] || "" }, renderCell(cell))))),
    ]);
    return el("div", { class: "table-wrap" }, tbl);
  }

  function renderGroupedTable(block, tabSlug) {
    const groups = [];
    for (const row of block.rows) {
      const last = groups[groups.length - 1];
      if (last && last.key === row[0].v) last.rows.push(row);
      else groups.push({ key: row[0].v, rows: [row] });
    }

    const categories = [...new Set(block.rows.map((r) => r.map(cellCategory).find(Boolean)).filter(Boolean))];
    const wrap = el("div", { class: "grouped" });
    const state = { cat: "", q: "" };
    const empty = el("p", { class: "empty", hidden: true, text: "Nothing matches that filter." });

    function apply() {
      let visibleTotal = 0;
      wrap.querySelectorAll(".group").forEach((g) => {
        let visible = 0;
        g.querySelectorAll(".card").forEach((card) => {
          const ok = (!state.cat || card.dataset.cat === state.cat) && (!state.q || card.dataset.search.includes(state.q));
          card.hidden = !ok;
          if (ok) visible++;
        });
        g.hidden = visible === 0;
        const count = g.querySelector(".group__count");
        if (count) count.textContent = `${visible} ${visible === 1 ? "spot" : "spots"}`;
        visibleTotal += visible;
      });
      empty.hidden = visibleTotal > 0;
    }

    const toolbar = el("div", { class: "toolbar" });
    const searchId = `search-${tabSlug}`;
    toolbar.append(el("div", { class: "search" }, [
      el("label", { for: searchId, class: "visually-hidden", text: "Search this section" }),
      el("span", { class: "search__icon", "aria-hidden": "true", text: "⌕" }),
      el("input", {
        id: searchId, type: "search", placeholder: "Search places, cities, tips…", autocomplete: "off",
        oninput: (e) => { state.q = e.target.value.trim().toLowerCase(); apply(); },
      }),
    ]));

    if (categories.length > 1) {
      const filterBar = el("div", { class: "filters", role: "group", "aria-label": "Filter by category" });
      ["", ...categories].forEach((cat) => {
        filterBar.append(el("button", {
          type: "button", class: `filter${cat ? ` filter--${slug(cat)}` : ""}`, "aria-pressed": String(cat === ""),
          text: cat || "All",
          onclick: (e) => {
            state.cat = cat;
            filterBar.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
            apply();
          },
        }));
      });
      toolbar.append(filterBar);
    }

    const jump = el("nav", { class: "jump", "aria-label": "Jump to stop" }, groups.map((g, idx) => {
      const name = g.key.split("\n")[0];
      return el("a", { href: `#${tabSlug}/g${idx}`, "data-target": `${tabSlug}-g${idx}`, text: name.replace(/^Stop\s+\d+\s*·\s*/, "") });
    }));
    toolbar.append(jump);
    wrap.append(toolbar);

    groups.forEach((g, idx) => {
      const [name, ...meta] = g.key.split("\n");
      const stop = name.match(/^Stop\s+(\d+)\s*·\s*(.*)$/);
      const section = el("section", { class: "group", id: `${tabSlug}-g${idx}`, "aria-labelledby": `${tabSlug}-g${idx}-h` }, [
        el("header", { class: "group__head" }, [
          el("span", { class: "group__num", "aria-hidden": "true", text: stop ? stop[1] : String(idx + 1) }),
          el("div", { class: "group__titles" }, [
            el("h3", { id: `${tabSlug}-g${idx}-h`, class: "group__title", text: stop ? stop[2] : name }),
            meta.length && el("p", { class: "group__meta", text: meta.join(" · ") }),
          ]),
          el("span", { class: "group__count" }),
        ]),
        el("div", { class: "cards" }, g.rows.map((row) => {
          const cat = row.map(cellCategory).find(Boolean) || "";
          const rest = row.slice(2, block.headers.length);
          return el("article", {
            class: `card${cat ? ` card--${slug(cat)}` : ""}${row[1].img ? " card--photo" : ""}`,
            "data-cat": cat, "data-search": row.map((c) => c.v).join(" ").toLowerCase(),
            "data-gquery": (CONFIG.googlePhotoTabs || []).includes(tabSlug)
              ? `${row[1].v.split("\n")[0].replace(/^📍\s*/, "").replace(CATEGORY, "")} ${name}` : null,
          }, [
            renderPhoto(row[1].img, idx),
            el("div", { class: "card__head" }, renderCell(row[1])),
            el("dl", { class: "card__body" }, rest.flatMap((cell, j) => cell.v ? [
              el("dt", { text: block.headers[j + 2] }),
              el("dd", {}, renderCell(cell)),
            ] : [])),
          ]);
        })),
      ]);
      wrap.append(section);
    });
    wrap.append(empty);
    apply();
    return wrap;
  }

  function renderTab(tab) {
    const parsed = parseTab(tab);
    const tabSlug = slug(tab.title);
    const panel = el("section", { class: "panel", id: `panel-${tabSlug}`, role: "tabpanel", "aria-labelledby": `tab-${tabSlug}` });
    panel.append(el("header", { class: "panel__head" }, [
      parsed.icon && el("span", { class: "panel__icon", "aria-hidden": "true", text: parsed.icon }),
      el("h2", { class: "panel__title", text: parsed.heading }),
    ]));

    for (const block of parsed.blocks) {
      if (block.type === "chips") panel.append(renderChips(block));
      else if (block.type === "subtitle") panel.append(el("p", { class: "panel__sub", text: block.text }));
      else if (block.type === "note") panel.append(el("p", { class: "note" }, [el("span", { "aria-hidden": "true", text: "💡" }), block.text.replace(/^💡\s*/, "")]));
      else if (block.type === "heading") panel.append(el("h3", { class: "section-title", text: block.text }));
      else if (block.type === "table") {
        if (block.heading) panel.append(el("h3", { class: "section-title", text: block.heading }));
        panel.append(isGrouped(block) ? renderGroupedTable(block, tabSlug) : renderPlainTable(block));
      }
    }
    googlePhotos(panel);
    return panel;
  }

  /* ---------- tabs & routing ---------- */

  const tabs = data.tabs.map((tab) => ({ tab, slug: slug(tab.title), icon: splitEmoji(tab.rows[0]?.[0]?.v || "").icon, panel: null }));

  tabs.forEach((t, idx) => {
    tablist.append(el("a", {
      class: "tab", role: "tab", id: `tab-${t.slug}`, href: `#${t.slug}`, "aria-controls": `panel-${t.slug}`,
      onkeydown: (e) => {
        const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        location.hash = next.slug;
        document.getElementById(`tab-${next.slug}`).focus();
      },
    }, [el("span", { class: "tab__icon", "aria-hidden": "true", text: t.icon }), el("span", { class: "tab__label", text: t.tab.title })]));
  });

  function show() {
    const [tabPart, sub] = decodeURIComponent(location.hash.slice(1)).split("/");
    const current = tabs.find((t) => t.slug === tabPart) || tabs[0];
    tabs.forEach((t) => {
      const active = t === current;
      const link = document.getElementById(`tab-${t.slug}`);
      link.setAttribute("aria-selected", String(active));
      link.tabIndex = active ? 0 : -1;
      if (active) tablist.scrollTo({ left: link.offsetLeft - (tablist.clientWidth - link.offsetWidth) / 2 });
    });
    if (!current.panel) current.panel = renderTab(current.tab);
    if (view.firstChild !== current.panel) {
      view.replaceChildren(current.panel);
      current.panel.classList.remove("panel--in");
      void current.panel.offsetWidth; // restart entry animation
      current.panel.classList.add("panel--in");
    }
    document.title = `${current.tab.title} · Japan 2027`;
    if (sub) {
      const target = document.getElementById(`${current.slug}-${sub}`);
      if (target) target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    } else if (tabPart) {
      const nav = document.querySelector(".tabs");
      if (window.scrollY > nav.offsetTop) window.scrollTo({ top: nav.offsetTop });
    }
  }

  window.addEventListener("hashchange", show);
  show();
})();
