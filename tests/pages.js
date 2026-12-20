/* Page checks: opens the site in a real browser (headless Edge or Chrome), desktop and phone size, in
   Standard mode, Epic mode (as on staging) and, when the private file is here, as the playtest site.
   Every page is opened. All requests that would leave this computer are blocked, so the tests can't send
   visitor stats, leaderboard scores or reports. */
const fs = require("fs");
const os = require("os");
const { PRIVATE, archives, playtestArchives, Report, serve, launch } = require("./lib");

const SIZES = { desktop: { width: 1280, height: 850 }, phone: { width: 375, height: 812 } };
const kw = (k) => k.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** Every page address, with the heading it should show (null = only check that it isn't an error page). */
function routesFor(A, epic) {
  const on = (x) => epic || !x.epic;
  const cards = A.cards.filter(on);
  return [
    ["#/", null], ["#/cards", "Cards"], ["#/rules", null], ["#/faq", null], ["#/compendium", null], ["#/errata", null],
    ["#/about", null], ["#/keywords", "Keywords"],
    ...[...new Set(cards.flatMap((c) => c.keywords || []))].map((k) => [`#/keyword/${kw(k)}`, k]),
    ...cards.map((c) => [`#/card/${c.id}`, c.name]),
    ...A.rules.filter(on).map((r) => [`#/rule/${r.id}`, r.title]),
    ...A.rulings.filter(on).map((r) => [`#/ruling/${r.id}`, null]),
    ...A.errata.filter(on).map((e) => [`#/errata-entry/${e.id}`, null]),
    ...A.compendium.sections.map((s) => [`#/s/${s.n}`, null, true]),
  ];
}

/** Runs inside the page: opens each address and reports what's wrong with it. */
async function sweep(routes) {
  const main = document.getElementById("main"), out = { bad: [], wide: [], heading: [], links: {} };
  const norm = (s) => (s || "").replace(/[•\s"“”]+/g, "").toLowerCase();
  const inst = document.documentElement;
  for (const [hash, title, maybe] of routes) {
    if (location.hash !== hash) {
      const changed = new Promise((ok) => addEventListener("hashchange", ok, { once: true }));
      location.hash = hash;
      await changed;
    }
    const text = main.textContent;
    const missing = text.includes("If an item does not appear in our records");
    if (missing && maybe) continue;                       // a Compendium section that only exists in Epic mode
    const junk = missing ? "shows the Not found page" : text.trim().length < 20 ? "is empty"
      : (text.match(/\bundefined\b|\bNaN\b|\[object |\*\*|\{[a-z]{3,}\}|%[A-Z_]{4,}%/) || [])[0];
    if (junk) out.bad.push(`${hash}: ${junk}`);
    if (title) {
      const h = [...main.querySelectorAll("h1")].map((x) => norm(x.textContent));
      if (!h.some((x) => x.includes(norm(title)))) out.heading.push(`${hash}: heading is "${h[0] || ""}", expected "${title}"`);
    }
    if (inst.scrollWidth > inst.clientWidth + 1) out.wide.push(`${hash}: ${inst.scrollWidth - inst.clientWidth}px too wide`);
    for (const a of main.querySelectorAll('a[href^="#/"]')) out.links[a.getAttribute("href")] ||= hash;
  }
  return out;
}

async function site(browser, port, { label, host, size, epic, A, R }) {
  const context = await browser.newContext({ viewport: SIZES[size], isMobile: size === "phone", hasTouch: size === "phone", reducedMotion: "reduce" });
  const errors = [];
  await context.route((url) => !/(^|\.)localhost$/.test(url.hostname), (r) => r.abort());
  await context.addInitScript((e) => { if (e && !localStorage.getItem("archives-mode")) localStorage.setItem("archives-mode", "epic"); }, epic);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${e.message} (on ${page.url().split("#")[1] || "/"})`));
  page.on("console", (m) => m.type() === "error" && !/^Failed to load resource: net::ERR_FAILED/.test(m.text()) && errors.push(m.text()));
  page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} for ${r.url()}`));
  await page.goto(`http://${host}:${port}/`);
  await page.waitForFunction(() => document.getElementById("main").textContent.length > 100);

  const routes = routesFor(A, epic);
  const res = await page.evaluate(sweep, routes);
  // follow links to any page that wasn't in the list
  const seen = new Set(routes.map((r) => r[0]));
  const more = Object.keys(res.links).filter((h) => !seen.has(h));
  const extra = await page.evaluate(sweep, more.map((h) => [h, null]));
  const from = (list) => list.map((m) => `${m} (linked from ${res.links[m.split(": ")[0]]})`);
  const name = (s) => `${label}, ${size}: ${s}`;
  R.check(name("every page opens, with no broken text"), res.bad, `${routes.length} pages`);
  R.check(name("every page has the right heading"), res.heading);
  R.check(name("no page is wider than the screen"), [...res.wide, ...extra.wide]);
  R.check(name("every link inside the site goes somewhere"), from(extra.bad), `${Object.keys(res.links).length} links`);
  await uses(page, context, { name, host, port, size, epic, A, R });
  R.check(name("no errors in the browser's console"), [...new Set(errors)]);
  await context.close();
}

/** Uses the site like a visitor would. */
async function uses(page, context, { name, host, port, size, epic, A, R }) {
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForFunction((h) => location.hash.startsWith(h), hash.split("?")[0]); };
  const step = async (what, fn) => {
    let problem;
    try { problem = await fn(); } catch (e) { problem = e.message.split("\n")[0]; }
    R.check(name(what), problem ? [problem] : []);
  };
  await step("search suggestions lead to the card", async () => {
    await go("#/about");
    await page.locator("#topsearch-input").fill("snap sh");
    await page.locator(".sg-row", { hasText: "Snap Shot" }).first().click({ timeout: 4000 });
    await page.waitForFunction(() => document.querySelector("#main h1")?.textContent.includes("Snap Shot"), null, { timeout: 4000 });
  });
  await step("typing a Compendium number in search jumps to it", async () => {
    await page.locator("#topsearch-input").fill("22.4");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.hash.startsWith("#/s/22"), null, { timeout: 4000 });
  });
  await step("card filters work together", async () => {
    const want = A.cards.filter((c) => (epic || !c.epic) && c.type === "Pilot" && c.factions.includes("Galactic Republic") && (c.keywords || []).includes("Clone")).length;
    await go("#/cards");
    await page.selectOption("#f-type", "Pilot"); await page.selectOption("#f-faction", "Galactic Republic"); await page.selectOption("#f-keyword", "Clone");
    const got = await page.locator("#f-count").textContent();
    const rows = await page.locator("#card-results .cardrow").count();
    if (got !== `${want} cards` || rows !== Math.min(want, 120)) return `expected ${want} cards, the page says "${got}" and lists ${rows}`;
  });
  await step("the light/dark theme switch works and is remembered", async () => {
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme || "");
    const before = await theme();
    await page.locator("#theme-toggle").click();
    const after = await theme();
    await page.reload(); await page.waitForFunction(() => document.getElementById("main").textContent.length > 100);
    if (after === before) return "nothing changed";
    if (await theme() !== after) return "the choice was lost on reload";
  });
  if (host === "staging.localhost") await step("the Epic switch hides Epic content in Standard mode", async () => {
    const secret = A.rules.find((r) => r.epic && r.source === "xe") || A.rules.find((r) => r.epic);
    await go("#/about");
    await Promise.all([page.waitForNavigation(), page.locator('.mode-toggle [data-mode="standard"]').click()]);
    await go(`#/rule/${secret.id}`);
    await page.waitForFunction(() => document.getElementById("main").textContent.includes("This is an Epic rule"), null, { timeout: 4000 });
  });
  if (host === "localhost") await step("no Epic or playtest content shows on the live site", async () => {
    const left = await page.evaluate(() => [document.querySelector(".mode-toggle") && "the Epic switch", document.querySelector(".staging-banner") && "a staging or playtest banner"].filter(Boolean));
    if (left.length) return left.join(", ");
  });
  if (host === "playtest.localhost") await step("the Judge Quiz is off on the playtest site", async () => {
    await go("#/quiz");
    if (await page.locator("#quiz-box").count()) return "the quiz is there";
  });
  else await step("a Judge Quiz question can be answered", async () => {
    await go("#/quiz");
    await page.locator("[data-quiz-answer]").first().click({ timeout: 4000 });
    await page.waitForFunction(() => /Correct|Not quite|Incorrect|official/i.test(document.getElementById("quiz-box").textContent) && document.querySelector("#quiz-box a[href]"), null, { timeout: 4000 });
  });
  if (host === "localhost") await step("every picture and icon font loads", () => page.evaluate(async () => {
    const A = window.ARCHIVES, bad = [];
    const srcs = [...new Set(A.rules.flatMap((r) => r.blocks.filter((b) => b.k === "fig").map((b) => b.src)))];
    await Promise.all(srcs.map(async (s) => { const i = new Image(); i.src = s; try { await i.decode(); } catch (e) { bad.push(s); } }));
    // an icon the font doesn't have is drawn as the same "missing" box as an unused character
    const cv = document.createElement("canvas"); cv.width = cv.height = 60; const g = cv.getContext("2d", { willReadFrequently: true });
    const draw = (font, ch) => { g.clearRect(0, 0, 60, 60); g.font = `36px ${font}`; g.fillText(ch, 8, 44); return g.getImageData(0, 0, 60, 60).data.join(""); };
    for (const [set, font] of [["ship", "XWingShips"], ["font", "XWingIcons"]]) {
      await document.fonts.load(`36px ${font}`);
      if (!document.fonts.check(`36px ${font}`)) bad.push(`${font} font`);
      const blank = draw(font, " "), box = draw(font, "\uE9F3");
      const used = set === "ship" ? new Set(A.cards.filter((c) => c.type === "Pilot").map((c) => c.ship.toLowerCase().replace(/[^a-z0-9]/g, "")))
        : new Set(JSON.stringify([A.cards, A.rules, A.rulings]).match(/\{[a-z]+\}/g).map((x) => x.slice(1, -1)));
      for (const k of used) { const ch = window.XWING_GLYPHS[set][k]; if (!ch) continue; const d = draw(font, ch); if (d === blank || d === box) bad.push(`${k} icon`); }
    }
    return bad.length ? `doesn't load: ${bad.join(", ")}` : "";
  }));
}

module.exports = async function pageChecks() {
  const R = new Report("PAGES: the site in a real browser");
  const A = archives(), P = fs.existsSync(PRIVATE) ? playtestArchives() : null;
  const server = await serve(P && `window.ARCHIVES = ${JSON.stringify(P)};`);
  const browser = await launch();
  try {
    const PA = P && { ...P, cards: [...P.cards, ...P.playtest.cards], rulings: [...P.rulings, ...P.playtest.rulings],
                      rules: [...P.rules, ...(P.playtest.rules || []).map((r) => ({ ...r, epic: true }))] };
    const jobs = ["desktop", "phone"].flatMap((size) => [
      { label: "Live", host: "localhost", epic: false, size, A },
      { label: "Staging in Epic mode", host: "staging.localhost", epic: true, size, A },
      ...(PA ? [{ label: "Playtest", host: "playtest.localhost", epic: true, size, A: PA }] : []),
    ]);
    // at most six at once, and fewer on a small computer; results are printed in a fixed order
    const parts = jobs.map(() => new Report(""));
    let next = 0;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Math.floor(os.cpus().length / 2))) }, async () => { while (next < jobs.length) { const i = next++; await site(browser, server.port, { ...jobs[i], R: parts[i] }); } }));
    parts.forEach((p) => R.results.push(...p.results));
    if (!P) R.check("Playtest site", [], "skipped: data/playtest-private.json isn't on this computer");
  } finally { await browser.close(); server.close(); }
  return R;
};
