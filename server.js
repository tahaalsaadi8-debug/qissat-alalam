'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const CHAPTER_LIMIT = 300;
const COOLDOWN_MS = 15000;

const COUNTRIES = {
  'عُمان':'🇴🇲','السعودية':'🇸🇦','الإمارات':'🇦🇪','قطر':'🇶🇦','الكويت':'🇰🇼','البحرين':'🇧🇭',
  'مصر':'🇪🇬','الأردن':'🇯🇴','العراق':'🇮🇶','اليمن':'🇾🇪','المغرب':'🇲🇦','الجزائر':'🇩🇿',
  'تونس':'🇹🇳','ليبيا':'🇱🇾','السودان':'🇸🇩','فلسطين':'🇵🇸','لبنان':'🇱🇧','سوريا':'🇸🇾',
  'أمريكا':'🇺🇸','بريطانيا':'🇬🇧','فرنسا':'🇫🇷','ألمانيا':'🇩🇪','إسبانيا':'🇪🇸','إيطاليا':'🇮🇹',
  'تركيا':'🇹🇷','الهند':'🇮🇳','باكستان':'🇵🇰','الصين':'🇨🇳','اليابان':'🇯🇵','كوريا':'🇰🇷',
  'البرازيل':'🇧🇷','المكسيك':'🇲🇽','كندا':'🇨🇦','أستراليا':'🇦🇺','روسيا':'🇷🇺','إندونيسيا':'🇮🇩',
  'ماليزيا':'🇲🇾','نيجيريا':'🇳🇬','كينيا':'🇰🇪','جنوب أفريقيا':'🇿🇦','أخرى':'🌍'
};

// جمل بدء الفصول والبذرة بترجمات يدوية (ar/en)
const OPENINGS = [
  { ar: 'في ليلة ما فيها قمر، وصلت رسالة غريبة إلى باب بيت ما يعرفه أحد، وكان مكتوب عليها جملة قصيرة غريبة:',
    en: 'On a moonless night, a strange letter arrived at the door of a house no one knew, and on it was written one short, strange sentence:' },
  { ar: 'صحى البطل على صوت يناديه باسمه من داخل المراية، ولما قرّب منها شاف وجهه يبتسم ويقول:',
    en: 'The hero woke to a voice calling his name from inside the mirror, and when he stepped closer, he saw his own face smiling and saying:' },
  { ar: 'آخر قطار بالمدينة وقف فجأة بنص الصحراء، ونزل منه رجل شايل صندوق يتحرك من داخل، وقال للركاب:',
    en: 'The last train in the city stopped suddenly in the middle of the desert, and a man stepped off carrying a box that moved from inside, and said to the passengers:' },
  { ar: 'لقى الصياد سمكة ذهبية تتكلم كل لغات العالم، بس طلبت منه طلب واحد غريب قبل ما تحقق أمنيته:',
    en: 'The fisherman found a golden fish that spoke every language in the world, but it asked him for one strange thing before granting his wish:' }
];

const SEED = {
  ar: 'في مدينة على طرف البحر، كان فيه باب قديم ما انفتح من مئة سنة، وكل ليلة يسمعون وراه خطوات تقرّب، لين سمعوا طرقة قوية وصوتاً يقول:',
  en: 'In a city by the sea, there was an old door that had not opened in a hundred years, and every night they heard footsteps approaching behind it, until they heard a loud knock and a voice saying:'
};

// اكتشاف لغة المساهمة من الحروف: عربية غالبة = ar، غيرها en
function detectLang(text) {
  const ar = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  return ar > 0 && ar >= en ? 'ar' : 'en';
}

// ترجمة عبر MyMemory المجانية بدون مفتاح؛ أي فشل/تحذير حصة يرجع null ولا يوقف الإضافة
function translate(text, from, to) {
  return new Promise(resolve => {
    const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) +
      '&langpair=' + from + '%7C' + to;
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    try {
      const req = https.get(url, { timeout: 3000 }, res => {
        let d = '';
        res.on('data', c => { d += c; if (d.length > 20000) req.destroy(); });
        res.on('end', () => {
          try {
            const j = JSON.parse(d);
            const t = j && j.responseData && j.responseData.translatedText;
            if (Number(j.responseStatus) === 200 && typeof t === 'string' && t.trim() &&
                !/MYMEMORY WARNING/i.test(t)) return finish(t.trim());
          } catch (e) { /* fallback */ }
          finish(null);
        });
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
    } catch (e) { finish(null); }
  });
}

// يرجع {ar, en}: الأصل في لغته والترجمة في الثانية، وعند فشل الترجمة الأصل في النسختين
async function bilingual(sentence, uiLang) {
  const hasLetters = /[\u0600-\u06FFA-Za-z]/.test(sentence);
  const from = hasLetters ? detectLang(sentence) : (uiLang === 'en' ? 'en' : 'ar');
  const to = from === 'ar' ? 'en' : 'ar';
  const translated = await translate(sentence, from, to);
  const other = translated || sentence;
  return from === 'ar' ? { ar: sentence, en: other } : { ar: other, en: sentence };
}

// فلتر أساسي قصير (عربي/إنجليزي) — يُقارن بعد التطبيع
const BAD = ['كس','زب','شرموط','قحبة','منيوك','خول','طيز','نيك','عاهرة','fuck','shit','bitch','dick','pussy','asshole','bastard','whore','nigger','faggot'];
const norm = s => s.toLowerCase().replace(/[ً-ٰٟ]/g,'').replace(/[إأآ]/g,'ا').replace(/ة/g,'ه').replace(/[^a-z؀-ۿ]/g,'');

let visits = 0;
const online = new Map();      // pid -> ts
const writers = new Set();     // pids كتبوا
const countryCount = {};       // دولة -> كلمات
const lastAdd = new Map();     // pid -> ts
let lastWriterPid = null;
let totalWords = 0;
const archive = [];            // فصول مغلقة
let chapter = null;

function newChapter(num) {
  const opening = OPENINGS[(num - 1) % OPENINGS.length];
  chapter = { num, opening, startedAt: Date.now(), words: [] };
  const intro = num === 1 ? SEED : opening;
  const gid = 'sys' + num;
  intro.ar.split(' ').forEach(w => chapter.words.push({
    w, ar: intro.ar, en: intro.en, name: 'الراوي', country: 'أخرى', flag: '📖', ts: Date.now(), sys: true, gid
  }));
  totalWords += intro.ar.split(' ').length;
}

// تجميع كلمات الفصل/الأرشيف في مساهمات (segments) كل وحدة بنصيها العربي والإنجليزي
function segmentsOf(words) {
  const segs = [];
  for (const x of words) {
    const last = segs[segs.length - 1];
    if (last && x.gid && last.gid === x.gid) { last.count++; continue; }
    segs.push({
      gid: x.gid || null, ar: x.ar || x.w, en: x.en || x.w,
      name: x.name, flag: x.flag, country: x.country, sys: !!x.sys, count: 1
    });
  }
  return segs;
}
newChapter(1);

function closeChapterIfFull() {
  if (chapter.words.length >= CHAPTER_LIMIT) {
    archive.push({ num: chapter.num, words: chapter.words, startedAt: chapter.startedAt, endedAt: Date.now() });
    newChapter(chapter.num + 1);
    lastWriterPid = null;
    return true;
  }
  return false;
}

function state() {
  const now = Date.now();
  for (const [pid, ts] of online) if (now - ts > 30000) online.delete(pid);
  const recent = [];
  const seen = new Set();
  const all = [...archive.flatMap(c => c.words), ...chapter.words];
  for (let i = all.length - 1; i >= 0 && recent.length < 8; i--) {
    const x = all[i];
    if (x.sys || seen.has(x.pid)) continue;
    seen.add(x.pid);
    const sentence = x.gid
      ? all.filter(y => y.gid === x.gid).map(y => y.w).join(' ')
      : x.w;
    recent.push({ name: x.name, country: x.country, flag: x.flag, word: sentence, sentence,
      sentenceAr: x.ar || sentence, sentenceEn: x.en || sentence });
  }
  const last = chapter.words[chapter.words.length - 1] || null;
  const lastSentence = last
    ? (last.gid ? chapter.words.filter(y => y.gid === last.gid).map(y => y.w).join(' ') : last.w)
    : null;
  return {
    chapter: chapter.num, limit: CHAPTER_LIMIT,
    words: chapter.words.map(x => ({ w: x.w, ar: x.ar || x.w, en: x.en || x.w, name: x.name, flag: x.flag, country: x.country, gid: x.gid || null, sys: !!x.sys })),
    segments: segmentsOf(chapter.words),
    lastWriter: last ? { name: last.name, flag: last.flag, country: last.country, word: lastSentence, sentence: lastSentence,
      sentenceAr: last.ar || lastSentence, sentenceEn: last.en || lastSentence, sys: !!last.sys } : null,
    totalWords, writers: writers.size, online: online.size, visits,
    recent,
    countries: Object.entries(countryCount).sort((a,b)=>b[1]-a[1]).slice(0,8)
      .map(([c,n]) => ({ country: c, flag: COUNTRIES[c] || '🌍', n })),
    archive: archive.map(c => ({ num: c.num, count: c.words.length }))
  };
}

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj));

function readBody(req) {
  return new Promise(resolve => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    visits++;
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html; charset=utf-8');
  }
  if (p === '/og.jpg') {
    const f = path.join(__dirname, 'public', 'og.jpg');
    if (!fs.existsSync(f)) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    return res.end(fs.readFileSync(f));
  }
  if (p === '/api/state') return json(res, 200, state());
  if (p.startsWith('/api/archive/')) {
    const n = parseInt(p.split('/').pop(), 10);
    const c = archive.find(x => x.num === n);
    if (!c) return json(res, 404, { error: url.searchParams.get('lang') === 'en' ? "We couldn't find that chapter" : 'ما لقينا الفصل' });
    const segs = segmentsOf(c.words);
    return json(res, 200, { num: c.num, segments: segs,
      text: segs.map(x => x.ar).join(' '), textAr: segs.map(x => x.ar).join(' '),
      textEn: segs.map(x => x.en).join(' ') });
  }
  if (p === '/api/heartbeat' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.pid) online.set(String(b.pid).slice(0, 64), Date.now());
    return json(res, 200, { online: state().online });
  }
  if ((p === '/api/word' || p === '/api/sentence') && req.method === 'POST') {
    const b = await readBody(req);
    const lang = b.lang === 'en' ? 'en' : 'ar';
    const msg = (ar, en) => lang === 'en' ? en : ar;
    const pid = String(b.pid || '').slice(0, 64);
    const sentence = String(b.sentence || b.word || '').trim().replace(/\s+/g, ' ');
    const tokens = sentence ? sentence.split(' ') : [];
    const name = (String(b.name || '').trim() || msg('كاتب مجهول', 'Anonymous writer')).slice(0, 20);
    const country = COUNTRIES[b.country] ? b.country : 'أخرى';
    if (!pid) return json(res, 400, { error: msg('حدّث الصفحة وحاول مرة ثانية', 'Refresh the page and try again') });
    if (!sentence) return json(res, 400, { error: msg('اكتب جملة قصيرة أول ✍️', 'Write a short sentence first ✍️') });
    if (tokens.length < 3) return json(res, 400, { error: msg('قرّبت! اكتب 3 كلمات على الأقل', 'Almost there! Write at least 3 words') });
    if (tokens.length > 5) return json(res, 400, { error: msg('طويلة شوي، خلّها 5 كلمات كحد أقصى', 'A little long — keep it to 5 words at most') });
    if (sentence.length > 90 || tokens.some(w => w.length > 24)) return json(res, 400, { error: msg('الجملة طويلة مرة، اختصرها شوي', 'That sentence is too long, shorten it a bit') });
    if (/https?:|www\.|\.(com|net|org|io|app|me|co)\b/i.test(sentence)) return json(res, 400, { error: msg('الروابط ممنوعة في القصة', 'Links are not allowed in the story') });
    if (tokens.some(w => { const n = norm(w); return BAD.some(bad => n.includes(norm(bad))); }))
      return json(res, 400, { error: msg('فيه كلمة ما تناسب القصة، بدّلها', "One word doesn't fit the story, please change it") });
    if (pid === lastWriterPid) return json(res, 429, { error: msg('أنت كتبت آخر جملة، خلّ غيرك يكمل بعدك', 'You wrote the last sentence — let someone else continue') });
    const now = Date.now();
    const wait = COOLDOWN_MS - (now - (lastAdd.get(pid) || 0));
    if (wait > 0) return json(res, 429, { error: msg(`اهدأ شوي، باقي ${Math.ceil(wait/1000)} ثانية وتقدر تكتب`, `Hang on, you can write again in ${Math.ceil(wait/1000)} seconds`), wait: Math.ceil(wait/1000) });
    const gid = 'g' + now.toString(36) + Math.random().toString(36).slice(2, 8);
    const bi = await bilingual(sentence, lang);
    tokens.forEach(w => chapter.words.push({ w, ar: bi.ar, en: bi.en, name, country, flag: COUNTRIES[country], ts: now, pid, gid }));
    totalWords += tokens.length;
    writers.add(pid);
    countryCount[country] = (countryCount[country] || 0) + tokens.length;
    lastAdd.set(pid, now);
    lastWriterPid = pid;
    online.set(pid, now);
    const closed = closeChapterIfFull();
    return json(res, 200, { ok: true, closed, state: state() });
  }
  if (p === '/admin' || p === '/api/admin/stats') {
    if (!ADMIN_KEY || url.searchParams.get('key') !== ADMIN_KEY) return send(res, 404, 'not found', 'text/plain');
    const s = state();
    if (p === '/api/admin/stats') return json(res, 200, s);
    return send(res, 200, `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>إحصائيات قصة العالم</title>
<body style="font-family:sans-serif;background:#f3e6cf;color:#2b2118;padding:24px">
<h1>📖 قصة العالم — إحصائيات</h1>
<p>الزيارات: <b>${s.visits}</b> · الكلمات: <b>${s.totalWords}</b> · الكتّاب: <b>${s.writers}</b> · متصلين الآن: <b>${s.online}</b></p>
<p>الفصل الحالي: <b>${s.chapter}</b> (${s.words.length}/${s.limit} كلمة) · فصول بالأرشيف: <b>${s.archive.length}</b></p>
<p>آخر كاتب: <b>${s.lastWriter ? s.lastWriter.flag + ' ' + s.lastWriter.name + ' — «' + s.lastWriter.sentence + '»' : '—'}</b></p>
</body></html>`, 'text/html; charset=utf-8');
  }
  return send(res, 404, 'not found', 'text/plain');
});

server.listen(PORT, () => console.log('qissat-alalam on :' + PORT));
