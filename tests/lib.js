/* Shared helpers for the test suite (see tests/run.js). */
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const SITE = path.join(ROOT, "site");
const PRIVATE = path.join(ROOT, "data", "playtest-private.json");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const json = (...p) => JSON.parse(read(...p));
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);

/** site/data/archives.js and site/js/icons.js are "window.X = {...};" files */
function windowFile(rel, name) {
  const window = {};
  new Function("window", read(rel))(window);
  return window[name];
}
const archives = () => windowFile("site/data/archives.js", "ARCHIVES");
const glyphs = () => windowFile("site/js/icons.js", "XWING_GLYPHS");

/** The site's data with the private playtest content, as the playtest site gets it (kept in memory only). */
function playtestArchives() {
  const py = [
    "import sys, io, json, contextlib",
    "sys.path.insert(0, 'tools')",
    "import build_data, build_playtest as bp",
    "with contextlib.redirect_stdout(io.StringIO()):",
    "    d = bp.load_site_data(); bp.strip_test_entries(d)",
    "    pt = build_data.load_playtest({c['id']: c for c in d['cards']}, bp.PRIVATE)",
    "d['playtest'] = pt; d['meta']['site'] = 'playtest'",
    "sys.stdout.buffer.write(json.dumps(d).encode())",
  ].join("\n");
  return JSON.parse(execFileSync("python", ["-c", py], { cwd: ROOT, maxBuffer: 1 << 28 }).toString("utf8"));
}

/** Collects results: check(name, problems) passes when the list of problems is empty. */
class Report {
  constructor(title) { this.title = title; this.results = []; }
  check(name, problems, detail = "") {
    const list = (Array.isArray(problems) ? problems : problems ? [problems] : []).map(String);
    this.results.push({ name, problems: list, detail });
    return !list.length;
  }
  get failed() { return this.results.filter((r) => r.problems.length).length; }
  print(limit = 12) {
    console.log(`\n${this.title}`);
    for (const r of this.results) {
      console.log(`  ${r.problems.length ? "FAIL" : "ok  "}  ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
      r.problems.slice(0, limit).forEach((p) => console.log(`          - ${p.slice(0, 300)}`));
      if (r.problems.length > limit) console.log(`          ... and ${r.problems.length - limit} more (use --all to see every one)`);
    }
  }
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp",
                ".ttf": "font/ttf", ".txt": "text/plain", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
/** Serves site/ on a free local port. playtest.localhost gets the playtest data instead of the public data. */
function serve(playtestJs) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(SITE, url === "/" ? "index.html" : url);
    if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": `${TYPES[path.extname(file)] || "application/octet-stream"}; charset=utf-8`, "Cache-Control": "no-store" });
    if (url === "/data/archives.js" && playtestJs && /^playtest\./.test(req.headers.host)) return res.end(playtestJs);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ port: server.address().port, close: () => { server.closeAllConnections(); server.close(); } })));
}

/** The browser already on this computer (Edge, else Chrome); nothing is downloaded. */
async function launch() {
  const { chromium } = require(path.join(ROOT, "tools", "node_modules", "playwright-core"));
  for (const channel of ["msedge", "chrome"]) {
    try { return await chromium.launch({ channel, headless: true }); } catch (e) { /* try the next one */ }
  }
  throw new Error("The page tests need Microsoft Edge or Google Chrome.");
}

module.exports = { ROOT, SITE, PRIVATE, read, json, sha, archives, glyphs, playtestArchives, Report, serve, launch };
