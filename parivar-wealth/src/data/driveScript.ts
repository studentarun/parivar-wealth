// Google Apps Script that copies everything to the owner's own Google Drive every night.
// It signs in with a view-only login made by the app, so it can read but never change the data.
export interface DriveConfig {
  url: string
  key: string
  email: string
  password: string
}

export const DRIVE_FOLDER = 'Parivar Wealth backup'

const BODY = String.raw`
// Run "setup" once. After that a copy is made every night by itself.
function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('backup').timeBased().everyDays(1).atHour(3).create();
  backup();
}

function backup() {
  var started = Date.now();
  var token = call_('/auth/v1/token?grant_type=password', { email: CONFIG.email, password: CONFIG.password }).access_token;
  var data = { app: 'parivar-wealth', format: 1, created_at: new Date().toISOString(), photos: {} };
  ['holders', 'instruments', 'sips', 'txns', 'assets'].forEach(function (t) { data[t] = rows_(t, 'id', token); });
  // A login that is not approved sees nothing. Never save an empty copy as if it were a backup.
  if (!data.holders.length) throw new Error('The backup login cannot see any data. Open the app, More, Backup & restore, and set up Google Drive again.');
  data.prices = rows_('prices', 'key,date', token).map(function (p) { return [p.key, p.date, Number(p.price)]; });
  data.settings = {};
  rows_('settings', 'key', token).forEach(function (s) {
    if (['nightly_status', 'backfill', 'last_backup', 'drive_backup'].indexOf(s.key) < 0) data.settings[s.key] = s.value;
  });
  data.users = [];

  var root = folder_(DriveApp.getRootFolder(), CONFIG.folder);
  var daily = folder_(root, 'data');
  var day = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  var name = 'parivar-wealth-backup-' + day + '.json';
  var same = daily.getFilesByName(name);
  var old = [];
  while (same.hasNext()) old.push(same.next());
  daily.createFile(name, JSON.stringify(data), 'application/json');
  old.forEach(function (f) { f.setTrashed(true); }); // only after the new copy is safely written

  // photos and files: each is copied once and kept, even if it is later deleted in the app
  var files = folder_(root, 'files');
  var have = {};
  var it = files.getFiles();
  while (it.hasNext()) have[it.next().getName()] = true;
  var failed = [], copied = 0, left = 0;
  data.assets.forEach(function (a) {
    (a.photos || []).forEach(function (path) {
      var n = path.split('/').join('__');
      if (have[n] || path.indexOf('data:') === 0) return;
      if (Date.now() - started > 4.5 * 60 * 1000) { left++; return; } // Google stops a script after 6 minutes
      var r = UrlFetchApp.fetch(CONFIG.url + '/storage/v1/object/authenticated/photos/' + path.split('/').map(encodeURIComponent).join('/'), {
        headers: { apikey: CONFIG.key, Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) { failed.push(n); return; }
      files.createFile(r.getBlob().setName(n));
      have[n] = true;
      copied++;
    });
  });

  // keep every copy of the last 31 days, and the first copy of each older month
  var limit = Utilities.formatDate(new Date(Date.now() - 31 * 86400000), 'Asia/Kolkata', 'yyyy-MM-dd');
  var all = [];
  var d = daily.getFiles();
  while (d.hasNext()) {
    var f = d.next(), m = f.getName().match(/^parivar-wealth-backup-(\d{4}-\d{2}-\d{2})\.json$/);
    if (m) all.push({ f: f, day: m[1] });
  }
  all.sort(function (a, b) { return a.day < b.day ? -1 : 1; });
  var month = {};
  all.forEach(function (x) {
    var first = !month[x.day.slice(0, 7)];
    month[x.day.slice(0, 7)] = true;
    if (x.day < limit && !first) x.f.setTrashed(true);
  });

  Logger.log('Backup done: ' + data.txns.length + ' entries, ' + data.assets.length + ' wealth items, ' + copied + ' new files' + (left ? ', ' + left + ' files left for the next run' : ''));
  // Google e-mails you when a nightly run fails
  if (failed.length) throw new Error('Data was saved, but ' + failed.length + ' files could not be read: ' + failed.slice(0, 5).join(', '));
}

function folder_(parent, name) {
  var f = parent.getFoldersByName(name);
  return f.hasNext() ? f.next() : parent.createFolder(name);
}

function call_(path, body, token) {
  var o = { headers: { apikey: CONFIG.key }, muteHttpExceptions: true };
  if (token) o.headers.Authorization = 'Bearer ' + token;
  if (body) { o.method = 'post'; o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch(CONFIG.url + path, o);
  if (r.getResponseCode() >= 300) throw new Error('The database answered ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

function rows_(table, order, token) {
  var out = [];
  for (;;) {
    var page = call_('/rest/v1/' + table + '?select=*&order=' + order + '&limit=1000&offset=' + out.length, null, token);
    out = out.concat(page);
    if (page.length < 1000) return out;
  }
}
`

export const driveScript = (c: DriveConfig) => `// Parivar Wealth: automatic backup to Google Drive
// Private: this holds the password of a view-only login. Don't share it.
var CONFIG = ${JSON.stringify({ ...c, folder: DRIVE_FOLDER }, null, 2)};
${BODY}`
