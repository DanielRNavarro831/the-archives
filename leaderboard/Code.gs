/**
 * Judge Quiz leaderboard for The Archives (Google Apps Script, attached to a Google Sheet).
 * Setup steps are in docs/MAINTAINING.md, "Judge Quiz leaderboard".
 *
 * Scores go in one tab per site ("live" and "staging"): Time | Name | Score | Session.
 * To take a name off the leaderboard, delete its row.
 * The "blocked words" tab (one per row, column A) stops names that contain any of them.
 */
const MAX_NAME = 32;
const MAX_SCORE = 5000;        // well above what the quiz allows today; raise it if the quiz grows past 500 questions
const MAX_PER_10_MIN = 40;     // saves accepted from everyone together, against flooding
const BOARDS = ['live', 'staging'];

function doGet(e) {
  const board = e && e.parameter && e.parameter.board;
  if (BOARDS.indexOf(board) < 0) return reply({ ok: false, error: 'Unknown leaderboard.' });
  return reply({ ok: true, top: top10(sheetFor(board)) });
}

function doPost(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { d = null; }
  if (!d || BOARDS.indexOf(d.board) < 0) return reply({ ok: false, error: 'That score could not be read.' });
  const name = cleanName(d.name);
  const score = d.score;
  const session = String(d.session || '');
  if (!name) return reply({ ok: false, error: 'Please enter a name.' });
  if (typeof score !== 'number' || score % 10 !== 0 || score < 10 || score > MAX_SCORE || !/^[\w-]{8,64}$/.test(session)) {
    return reply({ ok: false, error: 'That score is not valid.' });
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply({ ok: false, error: 'The leaderboard is busy. Please try again.' });
  try {
    if (blocked(name)) return reply({ ok: false, error: 'Please choose a different name.' });
    const sheet = sheetFor(d.board);
    const last = sheet.getLastRow();
    const known = last > 1 && sheet.getRange(2, 4, last - 1, 1).getValues().some(function (r) { return String(r[0]) === session; });
    if (!known) {                                        // each quiz session can be saved once
      const cache = CacheService.getScriptCache();
      const slot = 'n' + Math.floor(Date.now() / 600000);
      const n = Number(cache.get(slot) || 0);
      if (n >= MAX_PER_10_MIN) return reply({ ok: false, error: 'The leaderboard is busy. Please try again in a few minutes.' });
      cache.put(slot, String(n + 1), 900);
      // Sheets runs text that starts with "=" as a formula, whatever the cell's format. cleanName removes a
      // leading "=" or "+", and the invisible first character keeps every name as plain text (top10 takes it off).
      const row = sheet.getRange(last + 1, 1, 1, 4);
      row.setNumberFormats([['yyyy-mm-dd hh:mm:ss', '@', '0', '@']]);
      row.setValues([[new Date(), '\u200b' + name, score, session]]);
      SpreadsheetApp.flush();
    }
    return reply({ ok: true, top: top10(sheet) });
  } finally {
    lock.releaseLock();
  }
}

/** Highest score first; on a tie, the newest name is on top. */
function top10(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 3).getValues()
    .map(function (r, i) { return { name: cleanName(r[1]), score: Number(r[2]), row: i }; })
    .filter(function (r) { return r.name && r.score > 0; })
    .sort(function (a, b) { return b.score - a.score || b.row - a.row; })
    .slice(0, 10)
    .map(function (r) { return { name: r.name, score: r.score }; });
}

function cleanName(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s=+]+/, '').trim().slice(0, MAX_NAME).trim();
}

function blocked(name) {
  const sheet = SpreadsheetApp.getActive().getSheetByName('blocked words');
  if (!sheet || !sheet.getLastRow()) return false;
  const n = name.toLowerCase();
  return sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues().some(function (r) {
    const w = String(r[0]).trim().toLowerCase();
    return w && n.indexOf(w) >= 0;
  });
}

function sheetFor(board) {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(board);
  if (!sheet) {
    sheet = ss.insertSheet(board);
    sheet.appendRow(['Time', 'Name', 'Score', 'Session']);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
