// Maps forum / image-board tables into one Lazarus model. Only the columns listed
// here are ever read; everything else (emails, IPs, password hashes, sessions...)
// is dropped while parsing and never stored, even in memory.

export const PII = /(e-?mail|^ip$|_ip$|^ip_|ipaddress|ip_?addr|ipmd5|pass(word|wd)?|hash|salt|secret|token|session|^sid$|birth|phone|icq|^aim$|msn|yahoo|skype|jabber|actkey|newpasswd|form_salt|login_attempt|validation|secret_?answer|totp|recovery|cookie)/i;

const SUFFIX = {
  // phpBB 2/3
  posts: 'posts', posts_text: 'posts_text', topics: 'topics', forums: 'forums', attachments: 'attachments', users: 'users', config: 'config',
  // vBulletin
  post: 'vb_post', thread: 'vb_thread', forum: 'vb_forum', attachment: 'vb_attachment', user: 'vb_user', setting: 'vb_setting', filedata: 'vb_filedata',
  // SMF
  messages: 'smf_messages', boards: 'boards', members: 'smf_members', settings: 'smf_settings',
  // Wakaba
  comments: 'wakaba',
};

export function tableRole(name) {
  const n = name.toLowerCase();
  if (/^posts_[a-z0-9]+$/.test(n)) return 'vichan_posts';          // vichan: posts_<board>
  for (const [suf, role] of Object.entries(SUFFIX).sort((a, b) => b[0].length - a[0].length)) {
    if (n === suf || n.endsWith('_' + suf)) return role;
  }
  return null;
}

const pad = n => String(n).padStart(2, '0');
export function tsFromUnix(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n > 1e11 ? n : n * 1000);
  if (isNaN(d)) return '';
  return d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds());
}
export function tsFromAny(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' || /^\d{9,13}$/.test(v)) return tsFromUnix(v);
  const d = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z'));
  return isNaN(d) ? '' : tsFromUnix(d.getTime());
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return ENT[e.toLowerCase()] ?? m;
});
export const scrubText = s => s
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email removed]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip removed]');

const MEDIA_EXT = /\.(jpe?g|png|gif|webp|bmp|avif|mp4|webm|m4v|mov|ogv|flv)(\?[^\s"'<>\]]*)?$/i;
export const mediaKind = u => /\.(mp4|webm|m4v|mov|ogv|flv)(\?|$)/i.test(u) ? 'video' : 'image';

// Converts BBCode / phpBB XML / HTML bodies into plain text + media links.
export function bodyToText(raw) {
  let s = String(raw ?? '');
  const media = [];
  const add = u => { u = decode(u.trim()); if (u && !media.includes(u) && !/smilies|smileys|emoticons|\{SMILIES_PATH\}/i.test(u)) media.push(u); };
  s = s.replace(/\[(\/?[a-z*]+)(=[^\]]*?)?:[a-z0-9]{5,8}\]/gi, '[$1$2]');           // phpBB3 bbcode uid
  s = s.replace(/<!-- s(.*?) --><img[^>]*><!-- s\1 -->/g, '$1');                    // phpBB3 smilies
  if (/^\s*<[rt]>/.test(s)) {                                                           // phpBB 3.2+ stores XML
    s = s.replace(/<IMG\s+src="([^"]+)"[\s\S]*?<\/IMG>/g, (m, u) => { add(u); return ''; });
    s = s.replace(/<s>[\s\S]*?<\/s>|<e>[\s\S]*?<\/e>/g, '');
  }
  s = s.replace(/\[img[^\]]*\]([\s\S]*?)\[\/img\]/gi, (m, u) => { add(u); return ''; });
  s = s.replace(/<img[^>]+src=["']([^"']+)["'][^>]*>/gi, (m, u) => { if (MEDIA_EXT.test(u.split('#')[0])) add(u); return ''; });
  s = s.replace(/<a[^>]+href=["']([^"']+)["'][^>]*>/gi, (m, u) => { if (MEDIA_EXT.test(u)) add(u); return ''; });
  s = s.replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, (m, u, t) => (MEDIA_EXT.test(u) ? (add(u), t) : `${t} (${u})`));
  s = s.replace(/\[quote(?:=["']?([^\]"']*)["']?)?[^\]]*\]/gi, (m, who) => '\n> ' + (who ? who.split(';')[0] + ' wrote:\n> ' : ''));
  s = s.replace(/\[\/quote\]/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|blockquote)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/\[\/?[a-z*]+(=[^\]]*)?\]/gi, '');
  s = decode(s);
  for (const m of s.matchAll(/https?:\/\/[^\s"'<>\]]+/gi)) if (MEDIA_EXT.test(m[0])) add(m[0]);
  return { text: scrubText(s).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), media };
}

// ---------------------------------------------------------------------------
export class Mapper {
  constructor(sink) {
    this.sink = sink;
    this.report = new Map();      // table -> {role, rows, kept:Set, stripped:Set, ignored:Set}
    this.platformVotes = {};
    this.config = {};
  }
  wantTable(name) { return !!tableRole(name); }
  _rep(table, role, cols) {
    let r = this.report.get(table);
    if (!r) {
      r = { table, role, rows: 0, kept: new Set(), stripped: new Set(), ignored: new Set(), cols: cols ? [...cols] : [] };
      this.report.set(table, r);
    }
    return r;
  }
  vote(p) { this.platformVotes[p] = (this.platformVotes[p] || 0) + 1; }

  rows(table, cols, rows) {
    const role0 = tableRole(table);
    if (!cols) { this._rep(table, role0, null).rows += rows.length; this._rep(table, role0).noColumns = true; return; }
    const lc = cols.map(c => c.toLowerCase());
    const has = (...n) => n.every(x => lc.includes(x));
    let role = role0;
    if (role === 'posts') {
      if (has('post_text') || has('post_id', 'topic_id')) role = 'phpbb_posts';
      else if (has('parentid', 'message')) role = 'kusaba_posts';
      else if (has('parent', 'message')) role = 'tinyib_posts';
      else if (has('thread', 'body')) role = 'vichan_posts';
      else return;
    }
    if (role === 'boards') role = has('id_board') ? 'smf_boards' : has('uri') || has('dir') || has('name') && has('id') && !has('id_board') ? 'ib_boards' : 'smf_boards';
    if (role === 'topics') role = has('id_topic') ? 'smf_topics' : 'phpbb_topics';
    if (role === 'attachments') role = has('id_attach') ? 'smf_attachments' : 'phpbb_attachments';
    if (role === 'users') role = has('user_id') ? 'phpbb_users' : null;
    if (role === 'forums') role = 'phpbb_forums';
    if (role === 'config') role = has('config_name') ? 'phpbb_config' : null;
    if (!role) return;
    const rep = this._rep(table, role, cols);
    const used = USED[role] || [];
    if (!rep.classified) {
      rep.classified = true;
      for (const c of cols) {
        const l = c.toLowerCase();
        if (PII.test(l)) rep.stripped.add(c);
        else if (used.includes(l)) rep.kept.add(c);
        else rep.ignored.add(c);
      }
    }
    rep.rows += rows.length;
    const ix = {}; lc.forEach((c, i) => { if (used.includes(c)) ix[c] = i; });
    const handler = H[role];
    if (!handler) return;
    for (const r of rows) {
      const g = k => (ix[k] === undefined ? undefined : r[ix[k]]);
      handler.call(this, g, table);
    }
  }
}

const USED = {
  phpbb_posts: ['post_id', 'topic_id', 'forum_id', 'poster_id', 'post_time', 'post_subject', 'post_text', 'post_username'],
  posts_text: ['post_id', 'post_subject', 'post_text'],
  phpbb_topics: ['topic_id', 'forum_id', 'topic_title', 'topic_time', 'topic_first_poster_name', 'topic_replies', 'topic_posts_approved'],
  phpbb_forums: ['forum_id', 'forum_name', 'parent_id'],
  phpbb_attachments: ['attach_id', 'post_msg_id', 'topic_id', 'physical_filename', 'real_filename', 'mimetype', 'extension', 'filetime', 'filesize'],
  phpbb_users: ['user_id', 'username'],
  phpbb_config: ['config_name', 'config_value'],
  vb_post: ['postid', 'threadid', 'username', 'userid', 'dateline', 'title', 'pagetext'],
  vb_thread: ['threadid', 'forumid', 'title', 'dateline', 'postusername', 'replycount'],
  vb_forum: ['forumid', 'title', 'parentid'],
  vb_attachment: ['attachmentid', 'postid', 'contentid', 'filename', 'dateline', 'extension', 'filesize'],
  vb_user: ['userid', 'username'],
  vb_setting: ['varname', 'value'],
  smf_messages: ['id_msg', 'id_topic', 'id_board', 'poster_time', 'id_member', 'subject', 'poster_name', 'body'],
  smf_topics: ['id_topic', 'id_board', 'id_first_msg', 'num_replies'],
  smf_boards: ['id_board', 'name'],
  smf_attachments: ['id_attach', 'id_msg', 'filename', 'fileext', 'mime_type', 'size', 'attachment_type', 'id_thumb'],
  smf_members: ['id_member', 'member_name', 'real_name'],
  smf_settings: ['variable', 'value'],
  wakaba: ['num', 'parent', 'timestamp', 'name', 'trip', 'subject', 'comment', 'image', 'thumbnail', 'width', 'height', 'size'],
  vichan_posts: ['id', 'thread', 'subject', 'name', 'trip', 'body', 'time', 'files', 'file', 'thumb'],
  kusaba_posts: ['id', 'boardid', 'parentid', 'name', 'tripcode', 'subject', 'message', 'file', 'file_type', 'timestamp', 'thumb_w'],
  tinyib_posts: ['id', 'parent', 'timestamp', 'name', 'tripcode', 'subject', 'message', 'file', 'thumb', 'file_hex', 'file_original'],
  ib_boards: ['id', 'name', 'uri', 'dir', 'desc', 'title'],
};

const H = {
  phpbb_config(g) { const k = g('config_name'), v = g('config_value'); if (['server_name', 'script_path', 'server_protocol', 'cookie_domain', 'sitename'].includes(k)) this.config[k] = v; this.vote('phpbb'); },
  vb_setting(g) { if (g('varname') === 'bburl') this.config.bburl = g('value'); if (g('varname') === 'bbtitle') this.config.sitename = g('value'); },
  smf_settings(g) { const k = g('variable'); if (['smileys_url', 'avatar_url', 'theme_url'].includes(k)) this.config[k] = g('value'); },
  phpbb_forums(g) { this.vote('phpbb'); this.sink.board('f' + g('forum_id'), g('forum_name')); },
  phpbb_users(g) { this.sink.user('u' + g('user_id'), g('username')); },
  phpbb_topics(g) {
    this.vote('phpbb');
    this.sink.thread({ id: 't' + g('topic_id'), board: 'f' + g('forum_id'), title: g('topic_title'), ts: tsFromUnix(g('topic_time')), author: g('topic_first_poster_name') || '' });
  },
  phpbb_posts(g) {
    this.vote('phpbb');
    const { text, media } = bodyToText(g('post_text') ?? '');
    this.sink.post({ ext: 'p' + g('post_id'), thread: 't' + g('topic_id'), board: g('forum_id') != null ? 'f' + g('forum_id') : '', ts: tsFromUnix(g('post_time')), author: g('post_username') || '', authorRef: 'u' + g('poster_id'), subject: g('post_subject') || '', text, media });
  },
  posts_text(g) {
    const { text, media } = bodyToText(g('post_text') ?? '');
    this.sink.postText('p' + g('post_id'), g('post_subject') || '', text, media);
  },
  phpbb_attachments(g) {
    this.sink.attach({ post: 'p' + g('post_msg_id'), path: `download/file.php?id=${g('attach_id')}`, name: g('real_filename') || '', mime: g('mimetype') || '', ts: tsFromUnix(g('filetime')), length: g('filesize') });
  },
  vb_forum(g) { this.vote('vbulletin'); this.sink.board('f' + g('forumid'), g('title')); },
  vb_user(g) { this.sink.user('u' + g('userid'), g('username')); },
  vb_thread(g) { this.vote('vbulletin'); this.sink.thread({ id: 't' + g('threadid'), board: 'f' + g('forumid'), title: g('title'), ts: tsFromUnix(g('dateline')), author: g('postusername') || '' }); },
  vb_post(g) {
    this.vote('vbulletin');
    const { text, media } = bodyToText(g('pagetext') ?? '');
    this.sink.post({ ext: 'p' + g('postid'), thread: 't' + g('threadid'), board: '', ts: tsFromUnix(g('dateline')), author: g('username') || '', authorRef: 'u' + g('userid'), subject: g('title') || '', text, media });
  },
  vb_attachment(g) {
    const pid = g('postid') ?? g('contentid');
    this.sink.attach({ post: 'p' + pid, path: `attachment.php?attachmentid=${g('attachmentid')}`, name: g('filename') || '', mime: '', ts: tsFromUnix(g('dateline')), length: g('filesize') });
  },
  smf_boards(g) { this.vote('smf'); this.sink.board('b' + g('id_board'), g('name')); },
  smf_members(g) { this.sink.user('m' + g('id_member'), g('real_name') || g('member_name')); },
  smf_topics(g) { this.vote('smf'); this.sink.thread({ id: 't' + g('id_topic'), board: 'b' + g('id_board'), title: '', ts: '', author: '', firstPost: 'p' + g('id_first_msg') }); },
  smf_messages(g) {
    this.vote('smf');
    const { text, media } = bodyToText(g('body') ?? '');
    this.sink.post({ ext: 'p' + g('id_msg'), thread: 't' + g('id_topic'), board: 'b' + g('id_board'), ts: tsFromUnix(g('poster_time')), author: g('poster_name') || '', authorRef: 'm' + g('id_member'), subject: g('subject') || '', text, media });
  },
  smf_attachments(g) {
    if (Number(g('attachment_type')) === 3) return;   // thumbnails
    this.sink.attach({ post: 'p' + g('id_msg'), path: `index.php?action=dlattach;attach=${g('id_attach')}`, name: g('filename') || '', mime: g('mime_type') || '', ts: '', length: g('size'), smf: true });
  },
  wakaba(g, table) {
    this.vote('wakaba');
    const board = table.replace(/_?comments$/i, '') || 'board';
    const parent = Number(g('parent')) || 0, num = g('num');
    const { text, media } = bodyToText(g('comment') ?? '');
    const thread = board + ':' + (parent || num);
    const ts = tsFromUnix(g('timestamp'));
    const files = [];
    if (g('image')) files.push({ path: `${board}/${String(g('image')).replace(/^\/+/, '')}`, thumb: g('thumbnail') ? `${board}/${String(g('thumbnail')).replace(/^\/+/, '')}` : '' });
    if (!parent) this.sink.thread({ id: thread, board, title: g('subject') || text.slice(0, 90), ts, author: [g('name'), g('trip')].filter(Boolean).join(' ') });
    this.sink.post({ ext: board + ':' + num, thread, board, ts, author: [g('name'), g('trip')].filter(Boolean).join(' '), subject: g('subject') || '', text, media, files });
  },
  vichan_posts(g, table) {
    this.vote('vichan');
    const board = table.replace(/^posts_/i, '');
    const parent = Number(g('thread')) || 0, id = g('id');
    const { text, media } = bodyToText(g('body') ?? '');
    const thread = board + ':' + (parent || id);
    const ts = tsFromUnix(g('time'));
    const files = [];
    let fj = g('files');
    if (fj) { try { for (const f of JSON.parse(fj) || []) if (f && f.file && f.file !== 'deleted') files.push({ path: `${board}/src/${f.file}`, thumb: f.thumb && f.thumb !== 'spoiler' && f.thumb !== 'file' ? `${board}/thumb/${f.thumb}` : '' }); } catch {} }
    else if (g('file') && g('file') !== 'deleted') files.push({ path: `${board}/src/${g('file')}`, thumb: g('thumb') ? `${board}/thumb/${g('thumb')}` : '' });
    const author = [g('name'), g('trip')].filter(Boolean).join(' ');
    if (!parent) this.sink.thread({ id: thread, board, title: g('subject') || text.slice(0, 90), ts, author });
    this.sink.post({ ext: board + ':' + id, thread, board, ts, author, subject: g('subject') || '', text, media, files });
  },
  kusaba_posts(g) {
    this.vote('kusaba');
    const board = 'b' + g('boardid');
    const parent = Number(g('parentid')) || 0, id = g('id');
    const { text, media } = bodyToText(g('message') ?? '');
    const thread = board + ':' + (parent || id);
    const ts = tsFromUnix(g('timestamp'));
    const files = g('file') && g('file') !== 'removed' ? [{ path: `{board:${board}}/src/${g('file')}.${g('file_type')}`, thumb: `{board:${board}}/thumb/${g('file')}s.${g('file_type')}` }] : [];
    const author = [g('name'), g('tripcode')].filter(Boolean).join(' ');
    if (!parent) this.sink.thread({ id: thread, board, title: g('subject') || text.slice(0, 90), ts, author });
    this.sink.post({ ext: board + ':' + id, thread, board, ts, author, subject: g('subject') || '', text, media, files });
  },
  tinyib_posts(g) {
    this.vote('tinyib');
    const board = 'board';
    const parent = Number(g('parent')) || 0, id = g('id');
    const { text, media } = bodyToText(g('message') ?? '');
    const thread = board + ':' + (parent || id);
    const ts = tsFromUnix(g('timestamp'));
    const files = g('file') ? [{ path: `src/${g('file')}`, thumb: g('thumb') ? `thumb/${g('thumb')}` : '' }] : [];
    if (!parent) this.sink.thread({ id: thread, board, title: g('subject') || text.slice(0, 90), ts, author: g('name') || '' });
    this.sink.post({ ext: board + ':' + id, thread, board, ts, author: g('name') || '', subject: g('subject') || '', text, media, files });
  },
  ib_boards(g) {
    const uri = g('uri') || g('name') || g('dir');
    if (g('id') != null) this.sink.boardAlias('b' + g('id'), uri);
    this.sink.board(uri, g('title') || g('desc') || uri);
  },
};

export function guessBase(config, platform) {
  if (config.bburl) return String(config.bburl).replace(/\/+$/, '') + '/';
  if (config.server_name) {
    const proto = (config.server_protocol || 'http://').replace(/:?\/*$/, '://');
    return proto + config.server_name + ('/' + (config.script_path || '').replace(/^\/+|\/+$/g, '') + '/').replace(/\/+/g, '/');
  }
  for (const k of ['smileys_url', 'avatar_url', 'theme_url']) if (config[k]) return String(config[k]).replace(/\/(Smileys|avatars|Themes)\b.*$/i, '/');
  return '';
}
