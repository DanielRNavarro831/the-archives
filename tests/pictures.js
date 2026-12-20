/* Picture lock: ship icons, card icons and rules diagrams are checked by a person, once, then locked.
   A computer can't tell whether an icon is the RIGHT ship, so the sheets are approved by eye.
   tests/approved-pictures.json records what was approved. If any picture changes, moves to another rule, is
   added or disappears, the check fails and draws sheets of only the pictures that need another look. */
const fs = require("fs");
const path = require("path");
const { ROOT, SITE, sha, archives, glyphs, Report, serve, launch } = require("./lib");

const LOCK = path.join(ROOT, "tests", "approved-pictures.json");
// pictures tests/known.json says are unused on purpose (e.g. their rule is removed for now) stay locked while unused
const KNOWN_UNUSED = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "known.json"), "utf8")).unusedFigures || {};
const SHEETS = path.join(ROOT, "build", "picture-sheets");
const shipKey = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** name -> what it looks like now (font file + character, or the picture file itself) */
function current() {
  const A = archives(), G = glyphs();
  const shipFont = sha(path.join(SITE, "fonts", "xwing-miniatures-ships.ttf")), iconFont = sha(path.join(SITE, "fonts", "xwing-miniatures.ttf"));
  const now = { ships: {}, icons: {}, diagrams: {} }, draw = {};
  [...new Set(A.cards.filter((c) => c.type === "Pilot").map((c) => c.ship))].sort().forEach((s) => {
    const ch = G.ship[shipKey(s)] || "";
    now.ships[s] = `${shipFont} ${ch}`; draw[`ships|${s}`] = { cls: "xs", ch };
  });
  const SLOT = { "Force Power": "forcepower", "Tactical Relay": "tacticalrelay", "Device": "payload" };
  const used = new Set([
    ...(JSON.stringify([A.cards, A.rules, A.rulings, A.errata]).match(/\{[a-z]+\}/g) || []).map((x) => x.slice(1, -1)),
    ...A.cards.flatMap((c) => [...(c.slot || []).map((s) => SLOT[s] || s.toLowerCase()), ...(c.actions || []).map((a) => a.a),
      ...((c.stats && c.stats.attacks) || []).map((a) => a.arc)])]);
  [...used].filter((k) => G.font[k]).sort().forEach((k) => { now.icons[k] = `${iconFont} ${G.font[k]}`; draw[`icons|${k}`] = { cls: "xg", ch: G.font[k] }; });
  Object.entries(G.faction).sort().forEach(([f, ch]) => { now.icons[f] = `${iconFont} ${ch}`; draw[`icons|${f}`] = { cls: "xg", ch }; });
  A.rules.forEach((r) => r.blocks.filter((b) => b.k === "fig").forEach((b) => {
    const name = path.basename(b.src), file = path.join(SITE, b.src);
    const was = now.diagrams[name];
    now.diagrams[name] = was ? { ...was, rules: [...was.rules, r.id].sort() } : { picture: fs.existsSync(file) ? sha(file) : "missing", rules: [r.id] };
    (draw[`diagrams|${name}`] ||= { src: b.src, where: [] }).where.push(`${r.title}${r.epic ? " (Epic)" : ""}`);
  }));
  return { now, draw };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
async function drawSheets(todo, draw) {
  fs.rmSync(SHEETS, { recursive: true, force: true });
  fs.mkdirSync(SHEETS, { recursive: true });
  const server = await serve(), browser = await launch(), files = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    await page.route((u) => u.hostname !== "localhost", (r) => r.abort());
    let html = "";
    await page.route("**/sheet.html", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    const PER = { ships: 48, icons: 80, diagrams: 12 }, COLS = { ships: 6, icons: 8, diagrams: 4 };
    const jobs = Object.entries(todo).flatMap(([kind, names]) => {
      const pages = Math.ceil(names.length / PER[kind]);
      return Array.from({ length: pages }, (_, i) => ({ kind, names: names.slice(i * PER[kind], (i + 1) * PER[kind]), title: `${{ ships: "Ship icons", icons: "Card icons", diagrams: "Rules diagrams" }[kind]}${pages > 1 ? `, sheet ${i + 1} of ${pages}` : ""}`, file: `${kind}-${i + 1}.png` }));
    });
    for (const j of jobs) {
      const cell = (n) => {
        const d = draw[`${j.kind}|${n}`];
        return j.kind === "diagrams" ? `<div><div class="pic"><img src="/${esc(d.src)}"></div><b>${esc([...new Set(d.where)].join(" + "))}</b><small>${esc(n)}</small></div>`
          : `<div><div class="pic"><i class="${d.cls}">${esc(d.ch) || "NONE"}</i></div><b>${esc(n)}</b></div>`;
      };
      html = `<!doctype html><style>
        @font-face { font-family: S; src: url(/fonts/xwing-miniatures-ships.ttf); } @font-face { font-family: I; src: url(/fonts/xwing-miniatures.ttf); }
        body { margin: 0; padding: 24px; width: 1352px; background: #fff; color: #111; font: 15px "Segoe UI", sans-serif; }
        h1 { margin: 0 0 16px; font-size: 24px; } .grid { display: grid; grid-template-columns: repeat(${COLS[j.kind]}, 1fr); gap: 10px; }
        .grid > div { border: 1px solid #bbb; border-radius: 8px; padding: 8px; text-align: center; overflow-wrap: anywhere; }
        .pic { display: flex; align-items: center; justify-content: center; min-height: ${j.kind === "diagrams" ? 210 : 74}px; } img { max-width: 100%; max-height: 260px; background: #eee; }
        i { font-style: normal; line-height: 1.2; } .xs { font-family: S; font-size: 60px; } .xg { font-family: I; font-size: 44px; } b, small { display: block; } small { color: #666; }
        </style><h1>${esc(j.title)}</h1><div class="grid">${j.names.map(cell).join("")}</div>`;
      await page.goto(`http://localhost:${server.port}/sheet.html`);
      await page.evaluate(() => Promise.all([...document.fonts].map((f) => f.load().catch(() => {}))));
      const file = path.join(SHEETS, j.file);
      await page.screenshot({ path: file, fullPage: true });
      files.push(path.relative(ROOT, file).replace(/\\/g, "/"));
    }
  } finally { await browser.close(); server.close(); }
  return files;
}

module.exports = async function pictureChecks({ approve }) {
  const R = new Report("PICTURES: ship icons, card icons and diagrams against the approved sheets");
  const { now, draw } = current();
  const locked = fs.existsSync(LOCK) ? JSON.parse(fs.readFileSync(LOCK, "utf8")) : {};
  if (approve.length) {
    const wrong = approve.filter((k) => !(k in now));
    if (wrong.length) { R.check("Approving", `unknown: ${wrong.join(", ")} (choose from ${Object.keys(now).join(", ")})`); return R; }
    approve.forEach((k) => { locked[k] = now[k]; R.check(`Locked ${Object.keys(now[k]).length} ${k}`, []); });
    const { _readme, ...kinds } = locked;
    fs.writeFileSync(LOCK, JSON.stringify({ _readme: "Written by: node tests/run.js pictures --approve=<kinds>. Don't edit by hand.", ...kinds }, null, 1) + "\n");
    return R;
  }
  const todo = {};
  for (const kind of Object.keys(now)) {
    const was = locked[kind] || {}, text = JSON.stringify;
    const fresh = Object.keys(now[kind]).filter((n) => !(n in was)), gone = Object.keys(was).filter((n) => !(n in now[kind]) && !KNOWN_UNUSED[`figures/${n}`]);
    const changed = Object.keys(now[kind]).filter((n) => n in was && text(was[n]) !== text(now[kind][n]));
    todo[kind] = [...changed, ...fresh];
    R.check(`The ${kind} are the approved ones`, [...changed.map((n) => `changed: ${n}`), ...fresh.map((n) => `not approved yet: ${n}`), ...gone.map((n) => `gone: ${n}`)], `${Object.keys(now[kind]).length}`);
  }
  if (Object.values(todo).some((l) => l.length)) {
    const files = await drawSheets(todo, draw);
    R.check("Sheets to look at, then approve", files);
  }
  return R;
};
