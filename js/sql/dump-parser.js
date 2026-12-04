// Streaming SQL dump reader (MySQL / MariaDB / SQLite text dumps, plus PostgreSQL COPY).
// Feed it text chunks; it emits {table, columns} and row arrays for the tables you ask for.
// Runs in the browser worker; the file never leaves the machine.

export class DumpParser {
  constructor({ wantTable, onCreate, onRows }) {
    this.wantTable = wantTable; this.onCreate = onCreate; this.onRows = onRows;
    this.buf = ''; this.pos = 0; this.columns = new Map(); this.copy = null;
    this.stats = { statements: 0, inserts: 0, rows: 0, skippedRows: 0 };
  }
  push(text) {
    if (this.scan) this.scan.i -= this.pos;          // keep the scan position of an unfinished statement
    this.buf = this.buf.slice(this.pos) + text; this.pos = 0; this._drain(false);
  }
  end() { this._drain(true); }

  _drain(final) {
    const s = this.buf;
    while (this.pos < s.length) {
      if (this.copy) { if (!this._copyLines(final)) return; continue; }
      const st = this.scan || { i: this.pos, q: 0 };
      const end = findStatementEnd(s, this.pos, st);
      if (end < 0) { if (final) { this._statement(s.slice(this.pos)); this.pos = s.length; this.scan = null; } else this.scan = st; return; }
      this.scan = null;
      const stmt = s.slice(this.pos, end);
      this.pos = end + 1;
      this._statement(stmt);
    }
  }
  _copyLines(final) {
    const s = this.buf;
    for (;;) {
      const nl = s.indexOf('\n', this.pos);
      if (nl < 0) { if (final) this.pos = s.length; return false; }
      const line = s.slice(this.pos, nl).replace(/\r$/, ''); this.pos = nl + 1;
      if (line === '\\.') { this.copy = null; return true; }
      if (this.copy.want) {
        const vals = line.split('\t').map(v => v === '\\N' ? null : v.replace(/\\(.)/g, (m, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\' }[c] ?? c)));
        this.stats.rows++; this.onRows(this.copy.table, this.copy.cols, [vals]);
      }
    }
  }
  _statement(raw) {
    const stmt = stripLeadingComments(raw);
    if (!stmt) return;
    this.stats.statements++;
    const head = stmt.slice(0, 200).toUpperCase();
    if (head.startsWith('CREATE TABLE')) {
      const m = stmt.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:[`"[]?[\w$]+[`"\]]?\.)?[`"[]?[\w$]+[`"\]]?)\s*\(([\s\S]*)\)/i);
      if (!m) return;
      const table = unq(m[1].split('.').pop());
      const cols = [];
      for (const part of splitTopLevel(m[2])) {
        const t = part.trim();
        if (/^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FOREIGN|FULLTEXT|CHECK|SPATIAL)\b/i.test(t)) continue;
        const cm = t.match(/^([`"[]?)([^`"\]\s]+)\1\]?\s/);
        if (cm) cols.push(cm[2]);
      }
      this.columns.set(table.toLowerCase(), cols);
      this.onCreate?.(table, cols);
      return;
    }
    if (head.startsWith('COPY ')) {
      const m = stmt.match(/^COPY\s+((?:[\w"]+\.)?["\w]+)\s*\(([^)]*)\)\s+FROM\s+stdin/i);
      if (m) {
        const table = unq(m[1].split('.').pop());
        const cols = m[2].split(',').map(c => unq(c.trim()));
        this.copy = { table, cols, want: this.wantTable(table) };
        // COPY data starts after the newline that follows "stdin;"
        const nl = this.buf.indexOf('\n', this.pos); if (nl >= 0) this.pos = nl + 1;
      }
      return;
    }
    if (head.startsWith('INSERT') || head.startsWith('REPLACE')) {
      const m = stmt.match(/^(?:INSERT|REPLACE)\s+(?:LOW_PRIORITY\s+|DELAYED\s+|HIGH_PRIORITY\s+|IGNORE\s+|OR\s+\w+\s+)*INTO\s+((?:[`"[]?[\w$]+[`"\]]?\.)?[`"[]?[\w$]+[`"\]]?)\s*(\(([^)]*)\))?\s*VALUES\s*/i);
      if (!m) return;
      const table = unq(m[1].split('.').pop());
      this.stats.inserts++;
      if (!this.wantTable(table)) { this.stats.skippedRows++; return; }
      const cols = m[3] ? m[3].split(',').map(c => unq(c.trim())) : (this.columns.get(table.toLowerCase()) || null);
      const rows = parseTuples(stmt, m[0].length);
      this.stats.rows += rows.length;
      if (rows.length) this.onRows(table, cols, rows);
    }
  }
}

const unq = s => s.replace(/^[`"[]|[`"\]]$/g, '');

function stripLeadingComments(s) {
  let i = 0;
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s.startsWith('--', i) || s[i] === '#') { const nl = s.indexOf('\n', i); if (nl < 0) return ''; i = nl + 1; continue; }
    if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); if (e < 0) return ''; i = e + 2; continue; }
    break;
  }
  return s.slice(i).trim();
}

// Index of the ';' that ends the statement starting at `from`, or -1 if not in buffer yet.
// `st` ({i, q}) carries the scan position and quote state across chunks, so a huge
// extended INSERT is scanned once instead of once per chunk.
export function findStatementEnd(s, from, st = { i: from, q: 0 }) {
  let i = st.i, q = st.q;
  const n = s.length;
  const save = at => { st.i = at; st.q = q; return -1; };
  while (i < n) {
    const c = s.charCodeAt(i);
    if (q) {
      if (c === 92 && q !== 96) { if (i + 1 >= n) return save(i); i += 2; continue; }   // backslash escape (MySQL)
      if (c === q) { if (i + 1 >= n) return save(i); if (s.charCodeAt(i + 1) === q) { i += 2; continue; } q = 0; }
      i++; continue;
    }
    if (c === 39 || c === 34 || c === 96) { q = c; i++; continue; }  // ' " `
    if ((c === 45 || c === 47) && i + 2 >= n) return save(i);
    if (c === 45 && s.charCodeAt(i + 1) === 45 && /\s/.test(s[i + 2])) { const nl = s.indexOf('\n', i); if (nl < 0) return save(i); i = nl + 1; continue; }
    if (c === 35) { const nl = s.indexOf('\n', i); if (nl < 0) return save(i); i = nl + 1; continue; }
    if (c === 47 && s.charCodeAt(i + 1) === 42) { const e = s.indexOf('*/', i + 2); if (e < 0) return save(i); i = e + 2; continue; }
    if (c === 59) return i;
    i++;
  }
  return save(i);
}

function splitTopLevel(s) {
  const out = []; let depth = 0, q = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = 0; continue; }
    if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

const ESC = { '0': '\0', "'": "'", '"': '"', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\x1a', '\\': '\\', '%': '\\%', _: '\\_' };
export function parseTuples(s, i) {
  const rows = []; const n = s.length;
  while (i < n) {
    while (i < n && s[i] !== '(') { if (s[i] === ';') return rows; i++; }
    if (i >= n) break;
    i++;
    const row = [];
    for (;;) {
      while (i < n && (s[i] === ' ' || s[i] === '\n' || s[i] === '\r' || s[i] === '\t')) i++;
      let c = s[i];
      if (c === '_' && /^_(binary|utf8mb4|utf8|latin1)\s*'/i.test(s.slice(i, i + 12))) { i = s.indexOf("'", i); c = "'"; }
      if (c === "'" || c === '"') {
        const qc = c; i++; let out = ''; let start = i;
        for (;;) {
          const ch = s[i];
          if (ch === undefined) { out += s.slice(start); break; }
          if (ch === '\\') { out += s.slice(start, i) + (ESC[s[i + 1]] ?? s[i + 1]); i += 2; start = i; continue; }
          if (ch === qc) { if (s[i + 1] === qc) { out += s.slice(start, i) + qc; i += 2; start = i; continue; } out += s.slice(start, i); i++; break; }
          i++;
        }
        row.push(out);
      } else {
        let j = i; while (j < n && s[j] !== ',' && s[j] !== ')') j++;
        const tok = s.slice(i, j).trim(); i = j;
        if (/^null$/i.test(tok)) row.push(null);
        else if (/^0x[0-9a-f]*$/i.test(tok)) row.push(tok);
        else if (tok !== '' && !isNaN(tok)) row.push(Number(tok));
        else row.push(tok);
      }
      while (i < n && s[i] !== ',' && s[i] !== ')') i++;
      if (s[i] === ',') { i++; continue; }
      i++; break;
    }
    rows.push(row);
    while (i < n && s[i] !== ',' && s[i] !== ';' && s[i] !== '(') i++;
    if (s[i] === ',') i++;
    else if (s[i] === ';' || i >= n) break;
  }
  return rows;
}
