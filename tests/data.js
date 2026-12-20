/* Data checks: site/data/archives.js against YASB's data, and its own internal links.
   Deliberately does NOT use tools/yasb_cards.py: it reads YASB's values its own way, so a bug in the
   import shows up as a difference instead of being copied into the test. */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { ROOT, SITE, PRIVATE, read, json, archives, glyphs, Report } = require("./lib");

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = (v) => JSON.stringify(v === undefined ? null : v).slice(0, 110);
const nil = (v) => (v === undefined || v === null || v === 0 || (Array.isArray(v) && !v.length) ? null : v);
/** letters and digits only, icons as a marker: compares wording, not markup */
const words = (s) => String(s || "")
  .replace(/<i class ?= ?"?flavor_text"?>[\s\S]*?<\/i>/g, " ").replace(/<i>\s*Errata[^<]*<\/i>/g, " ")
  .replace(/%([A-Z_]+)%/g, (m, k) => (k === "LINEBREAK" ? " " : "§"))
  .replace(/<i class="xwing[^>]*><\/i>/g, "§").replace(/<[^>]+>/g, " ").replace(/\{[a-z]+\}/g, "§")
  .toLowerCase().replace(/[^a-z0-9§]+/g, "");

const ACTION = { "Rotate Arc": "rotate" };
const actions = (list) => (list || []).map((raw) => {
  let s = raw.replace(/^\*/, ""), c = "white", linked = false;
  if (s.startsWith("R-")) { c = "red"; s = s.slice(2); } else if (s.startsWith("F-")) { c = "purple"; s = s.slice(2); }
  if (s.startsWith(">")) { linked = true; s = s.slice(1).trim(); }
  return `${c}${linked ? ">" : ""}${ACTION[s] || s.toLowerCase().replace(/[^a-z]/g, "")}`;
});
const siteActions = (list) => (list || []).map((a) => `${a.c}${a.linked ? ">" : ""}${a.a}`);
const ARCS = { attack: "frontarc", attackf: "fullfrontarc", attackb: "reararc", attackt: "singleturretarc",
               attackdt: "doubleturretarc", attackbull: "bullseyearc", attackl: "leftarc", attackr: "rightarc" };
const SLOT = { Device: "Payload", Force: "Force Power" };

module.exports = function dataChecks() {
  const R = new Report("DATA: the site's cards against YASB, and its own links");
  const A = archives(), Y = json("data", "yasb", "yasb-cards.json"), T = Y.translations;
  const known = json("tests", "known.json");
  const curated = json("data", "cards-curated.json");
  const named = (list) => list.filter((x) => x.name && !x.skip);

  // ---- every card is present, once
  const site = new Map();
  A.cards.forEach((c) => site.set(`${c.type}|${c.yasbKey}|${c.type === "Pilot" ? c.ship : ""}`, c));
  const slug = (s) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const dropped = new Set(Object.keys(curated.dropCards).concat(Object.keys(curated.mergeDevices)));
  const devices = new Set(A.cards.flatMap((c) => (c.devices || []).map((d) => d.name)));
  const kinds = [["pilotsById", "Pilot", "pilot"], ["upgradesById", "Upgrade", "upgrade"], ["damageById", "Damage Card", "damage"],
                 ["chassisById", "Ship Ability", "chassis"], ["conditionsById", "Condition", "condition"]];
  const pairs = [], missing = [];
  for (const [arr, type, tr] of kinds) for (const y of named(Y[arr])) {
    const c = site.get(`${type}|${y.name}|${type === "Pilot" ? y.ship : ""}`) || (type === "Condition" && site.get(`Remote|${y.name}|`));
    if (c) { pairs.push([y, c, type, (T[`${tr}_translations`][y.name] || {}).text]); continue; }
    const id = type === "Upgrade" ? `${slug(y.name)}-${slug(SLOT[y.slot] || y.slot)}` : slug(y.name);
    if (!dropped.has(id) && !devices.has(y.name)) missing.push(`${type} "${y.name}" is in YASB but not on the site (or listed in dropCards)`);
  }
  const matched = new Set(pairs.map((p) => p[1]));
  R.check("Every YASB card is on the site", missing, `${pairs.length} cards`);
  R.check("Every site card is in YASB or a rules document",
    A.cards.filter((c) => !matched.has(c) && c.origin !== "unprinted").map((c) => `${c.id} isn't in YASB`));
  const ids = A.cards.map((c) => c.id);
  R.check("No two cards share an address", ids.filter((x, i) => ids.indexOf(x) !== i));

  // ---- values
  const kwEdits = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "keyword-edits.json"), "utf8")).cards;
  const kwWant = (c, list) => { const e = kwEdits[c.id] || {}; return [...new Set([...list.filter((k) => !(e.remove || []).includes(k)), ...(e.add || [])])]; };
  const edits = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "card-edits.json"), "utf8")).cards;
  const edited = (id) => (edits[id] || {}).set || {};
  const diff = {};
  const cmp = (what, c, want, got) => { diff[what] = diff[what] || []; if (!same(nil(want), nil(got))) diff[what].push(`${c.id}: YASB ${show(want)}, site ${show(got)}`); };
  for (const [y, c, type, text] of pairs) {
    const ed = edited(c.id);
    cmp("Card text", c, words(ed.text ?? text) || null, words(c.text) || null);
    if (type !== "Pilot" && type !== "Upgrade") continue;
    cmp("Charges, Force and limits", c, [y.charge, y.force, y.recurring, y.unique ? 1 : y.max_per_squad].map(nil), [c.charge, c.force, c.recurring, c.limited].map(nil));
    if (type === "Pilot") {
      const s = { ...Y.ships[y.ship], ...(y.ship_override || {}) };
      cmp("Pilot faction, ship and initiative", c, [[y.faction], y.ship, ed.initiative ?? y.skill], [c.factions, c.ship, c.initiative]);
      cmp("Pilot attack, agility, hull and shields", c,
        [Object.keys(ARCS).filter((k) => k in s).map((k) => `${ARCS[k]} ${s[k]}`).sort(), s.agility, s.hull, s.shields, s.energy].map((v) => v ?? null),
        [c.stats.attacks.map((a) => `${a.arc} ${a.v}`).sort(), c.stats.agility, c.stats.hull, c.stats.shields, c.stats.energy].map((v) => v ?? null));
      cmp("Pilot actions", c, ed.actions ? siteActions(ed.actions)
        : actions(s.actions).map((a) => ((y.keyword || []).includes("Droid") ? a.replace("focus", "calculate") : a)), siteActions(c.actions));
      cmp("Pilot maneuver dials", c, s.maneuvers, c.dial);
      cmp("Pilot base sizes", c, s.base, c.base_size);
      cmp("Pilot ship abilities", c, (y.chassis || s.chassis) ? words(edited((c.shipAbility || {}).id).text ?? (T.chassis_translations[y.chassis || s.chassis] || {}).text) : null, c.shipAbility ? words(c.shipAbility.text) : null);
      cmp("Keywords", c, kwWant(c, [...(y.keyword || []), ...(Y.ships[y.ship].keyword || []).filter((k) => k !== "TIE")]), c.keywords);
    } else {
      const slots = [y.slot, ...(y.also_occupies_upgrades || []).filter((s) => s !== y.slot)].map((s) => SLOT[s] || s);
      cmp("Upgrade slots and factions", c, [ed.slot || slots, ed.factions || [].concat(y.faction || (y.restrictions || []).filter((r) => r[0] === "FactionOrKeyword").flatMap((r) => r.slice(2)))], [c.slot, c.factions]);
      cmp("Upgrade ship restrictions", c, ed.restrictedShip || y.ship, c.restrictedShip);
      cmp("Upgrade other restrictions are shown", c, !!(y.restrictions && y.restrictions.length) || null, !!c.restriction || null);
      cmp("Keywords", c, kwWant(c, y.keyword || []), c.keywords);
    }
  }
  for (const [k, v] of Object.entries(diff)) R.check(`${k}: same as YASB`, v);

  // ---- things that must never appear
  const banned = [];
  A.cards.forEach((c) => {
    for (const k of ["points", "loadoutValue", "slots", "upgradeBar", "cost"]) if (k in c) banned.push(`${c.id} has "${k}"`);
    if ("loadout" in c && c.loadout !== "Standard loadout") banned.push(`${c.id}: loadout is ${show(c.loadout)}`);
  });
  R.check("No points, loadout values or pilot upgrade bars", banned);

  // ---- markup
  const G = glyphs(), texts = [];
  const add = (where, t) => t && texts.push([where, t]);
  A.cards.forEach((c) => { add(c.id, c.text); add(c.id, c.shipAbility && c.shipAbility.text); (c.devices || []).forEach((d) => add(c.id, d.text)); });
  A.rulings.forEach((r) => { add(r.id, r.q); r.a.forEach((t) => add(r.id, t)); });
  A.errata.forEach((e) => { e.text.forEach((t) => add(e.id, t)); add(e.id, e.cardText); });
  A.rules.forEach((r) => r.blocks.forEach((b) => { add(r.id, b.t); add(r.id, b.cap); }));
  R.check("No leftover markup in any text", texts.flatMap(([w, t]) => {
    const m = t.match(/%[A-Z_]{3,}%|<\/?[a-z][^>]*>|\bundefined\b|\uFFFD|â€|Ã./);
    return m ? [`${w}: "${m[0]}"`] : t.split("\n").some((l) => (l.match(/\*\*/g) || []).length % 2) ? [`${w}: unpaired ** in "${t.slice(0, 60)}"`] : [];
  }), `${texts.length} texts`);
  const app = read("site", "js", "app.js");
  const iconNames = new Set([...Object.keys(G.font), ...[...app.slice(app.indexOf("const ICONS"), app.indexOf("// ---------- helpers")).matchAll(/([a-z]+): \[/g)].map((m) => m[1])]);
  R.check("Every {icon} in the text is one the site can draw", [...new Set(texts.flatMap(([w, t]) =>
    [...t.matchAll(/\{([a-z-]+)\}/g)].filter((m) => !iconNames.has(m[1])).map((m) => `{${m[1]}} in ${w}`)))]);
  const shipKey = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  R.check("Every pilot's ship has an icon", [...new Set(A.cards.filter((c) => c.type === "Pilot" && !G.ship[shipKey(c.ship)]).map((c) => c.ship))]);
  R.check("Every faction has an icon", [...new Set(A.cards.flatMap((c) => c.factions))].filter((f) => !G.faction[f]));

  // ---- links between things
  const card = new Set(ids), ruling = new Set(A.rulings.map((r) => r.id)), errata = new Set(A.errata.map((e) => e.id)), rule = new Set(A.rules.map((r) => r.id));
  const broken = [];
  const need = (from, what, set, list) => (list || []).forEach((id) => set.has(id) || broken.push(`${from}: unknown ${what} ${id}`));
  A.cards.forEach((c) => {
    need(c.id, "ruling", ruling, [...c.rulings, ...(c.relatedRulings || [])]); need(c.id, "erratum", errata, c.errata);
    for (const k of ["assigns", "assignedBy", "makes", "madeBy"]) need(c.id, `card (${k})`, card, c[k]);
    const twice = (c.relatedRulings || []).filter((id) => c.rulings.includes(id));
    if (twice.length) broken.push(`${c.id}: ${twice} is both a ruling and a related ruling`);
    (c.standardUpgrades || []).forEach((k) => site.has(`Upgrade|${k}|`) || broken.push(`${c.id}: unknown loadout upgrade "${k}"`));
  });
  const byId = Object.fromEntries(A.cards.map((c) => [c.id, c]));
  A.rulings.forEach((r) => { need(r.id, "card", card, r.cards); r.cards.forEach((id) => byId[id] && !byId[id].rulings.includes(r.id) && broken.push(`${r.id} names ${id}, but that card doesn't show it`)); });
  A.errata.forEach((e) => need(e.id, "card", card, e.cards));
  Object.values(A.meta.cardRedirects || {}).forEach((id) => need("redirect", "card", card, [id]));
  Object.values(A.meta.rulingRedirects || {}).forEach((id) => need("redirect", "ruling", ruling, [id]));
  const removedRules = new Set(((json("data", "sources.json").removedRules || {}).rules || []).map((id) => `removed:${id}`));
  A.compendium.sections.forEach((s) => s.items.forEach((i) => {
    if (i.kind === "removed") return removedRules.has(i.ref) || broken.push(`Compendium ${s.n}.${i.p}: placeholder for a rule that isn't in removedRules (${i.ref})`);
    const set = i.kind === "ruling" ? ruling : i.kind === "erratum" ? errata : rule;
    need(`Compendium ${s.n}.${i.p || ""}`, i.kind, set, [i.ref]);
  }));
  for (const [name, list] of [["ruling", A.rulings], ["erratum", A.errata], ["rule", A.rules]]) {
    const l = list.map((x) => x.id); l.forEach((x, i) => l.indexOf(x) !== i && broken.push(`two ${name} entries share the id ${x}`));
  }
  R.check("Links between cards, rulings, errata and rules all work", broken);

  const related = json("data", "related-rulings.json").rulings, lost = [];
  for (const [rid, e] of Object.entries(related)) for (const g of e.groups || []) if (g.status === "approved")
    for (const id of g.cards || []) if (byId[id] && ruling.has(rid) && !byId[id].rulings.includes(rid) && !(byId[id].relatedRulings || []).includes(rid)) lost.push(`${rid} on ${id}`);
  R.check("Every approved related ruling is on its card", lost);

  const quiz = json("data", "quiz-questions.json");
  R.check("Every quiz question belongs to a ruling", Object.keys(quiz).filter((k) => !k.startsWith("_") && !ruling.has(k)));

  const figs = new Set(A.rules.flatMap((r) => r.blocks.filter((b) => b.k === "fig").map((b) => b.src)));
  const files = fs.readdirSync(path.join(SITE, "figures")).map((f) => `figures/${f}`);
  R.check("Every rules diagram has its picture, and every picture is used",
    [...[...figs].filter((f) => !files.includes(f)).map((f) => `missing ${f}`), ...files.filter((f) => !figs.has(f) && !known.unusedFigures[f]).map((f) => `unused ${f}`)], `${figs.size} pictures`);

  // ---- nothing from the private playtest file in anything that gets published
  if (fs.existsSync(PRIVATE)) {
    const P = JSON.parse(fs.readFileSync(PRIVATE, "utf8"));
    const tracked = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT }).toString().split("\n").filter((f) => /\.(js|json|html|txt|css|md|py|gs|yml|coffee)$/.test(f) && fs.existsSync(path.join(ROOT, f)));
    // file contents are compared with quotes/escapes removed, so JSON escaping can't hide a match
    const plain = (s) => s.replace(/\\[nrt]/g, "").replace(/%LINEBREAK%|<[^<>]*>/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const pool = tracked.map((f) => { const raw = read(f); return [f, plain(raw), raw]; });
    const publicIds = new Set(ids), secrets = [];
    for (const c of [...P.cards, ...(P.held || [])]) {
      if (!publicIds.has(c.id)) secrets.push([`card id ${c.id}`, `"${c.id}"`, true]);
      for (const t of [c.text, c.shipAbility && c.shipAbility.text]) if (t && t.length > 40) secrets.push([`text of ${c.name}`, plain(t)]);
    }
    for (const r of P.rulings || []) if (!r.url) for (const t of [r.q, ...r.a]) if (t.length > 40) secrets.push([`ruling ${r.id}`, plain(t)]);
    for (const r of P.rules || []) for (const b of r.blocks || []) if ((b.t || "").length > 60) secrets.push([`rule page ${r.id}`, plain(b.t)]);
    // a text stops being secret only when an official source has it (YASB, the XWA documents, the forum),
    // never because it's already in the site's own data: that would hide the very leak this looks for
    const raw = path.join(ROOT, "data", "raw");
    const official = plain([read("data", "yasb", "source", "cards-en.coffee"), read("data", "forum", "threads.json"),
      ...fs.readdirSync(raw).map((f) => fs.readFileSync(path.join(raw, f), "utf8"))].join(" "));
    const leaks = secrets.filter(([, s, isId]) => isId || !official.includes(s)).flatMap(([what, s, isId]) =>
      pool.filter(([f, t, raw]) => (isId ? f.startsWith("site/") && raw.includes(s) : t.includes(s))).map(([f]) => `${what} is in ${f}`));
    R.check("No private playtest content in files that get published", leaks, `${secrets.length} texts, ${tracked.length} files`);
  }
  return R;
};
