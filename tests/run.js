/* The Archives test suite.
 *
 *   node tests/run.js                    everything
 *   node tests/run.js data               only the data checks (a second or two)
 *   node tests/run.js pages              only the page checks, in a real browser
 *   node tests/run.js pictures           only the picture lock
 *   node tests/run.js pictures --approve=ships,icons,diagrams
 *                                        lock those pictures as they are now (only after looking at the sheets)
 *   --all  list every problem, not just the first dozen of each
 *
 * Exits with an error if anything fails. See docs/MAINTAINING.md.
 */
const t0 = Date.now();
const args = process.argv.slice(2);
const want = args.filter((a) => !a.startsWith("--"));
const suites = ["data", "pages", "pictures"];
const approve = args.filter((a) => a.startsWith("--approve=")).flatMap((a) => a.slice(10).split(","));
if (args.includes("--approve")) { console.error("Say which pictures: --approve=ships,icons,diagrams"); process.exit(2); }
const unknown = want.filter((w) => !suites.includes(w));
if (unknown.length) { console.error(`Unknown: ${unknown.join(", ")}. Choose from ${suites.join(", ")}.`); process.exit(2); }
(async () => {
  const run = suites.filter((s) => !want.length || want.includes(s));
  const reports = await Promise.all(run.map(async (s) => require(`./${s}.js`)({ approve })));
  reports.forEach((r) => r.print(args.includes("--all") ? Infinity : 12));
  const failed = reports.reduce((n, r) => n + r.failed, 0), total = reports.reduce((n, r) => n + r.results.length, 0);
  console.log(`\n${failed ? `${failed} of ${total} checks FAILED` : `All ${total} checks passed`} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
