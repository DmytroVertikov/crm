// mrz.js — разбор машиночитаемой зоны (MRZ) документов ICAO 9303: TD3 (паспорт), TD2, TD1 (ID-карта).
// Без зависимостей. Проверяет контрольные цифры и сообщает, какие поля сомнительны.

export const VERSION = '7';

const W = [7, 3, 1];
const val = (c) => (c === '<' ? 0 : c >= '0' && c <= '9' ? +c : c.charCodeAt(0) - 55);
const checkDigit = (s) => [...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10;

// Типичные ошибки OCR: в числовых полях буквы -> цифры, в буквенных цифры -> буквы
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };
const TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B' };
const num = (s) => [...s].map((c) => TO_DIGIT[c] ?? c).join('');
const alpha = (s) => [...s].map((c) => TO_ALPHA[c] ?? c).join('');

const fit = (s, n) => (s.length >= n ? s.slice(0, n) : s.padEnd(n, '<'));

// Если OCR потерял или добавил символы, выравниваем длину за счёт самой длинной серии "<"
// (заполнитель), чтобы поля с фиксированными позициями не сдвигались.
function fixLen(s, n) {
  if (s.length === n) return s;
  let best = { i: -1, len: 0 };
  const re = /<+/g;
  let m;
  while ((m = re.exec(s))) if (m[0].length > best.len) best = { i: m.index, len: m[0].length };
  const d = n - s.length;
  if (best.len >= 4 && best.len + d >= 2) {
    return s.slice(0, best.i) + '<'.repeat(best.len + d) + s.slice(best.i + best.len);
  }
  return fit(s, n);
}

function cleanLines(text) {
  return text
    .toUpperCase()
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, '').replace(/[«‹〈]/g, '<').replace(/[^A-Z0-9<]/g, '<'))
    .filter((l) => l.length >= 28 && /</.test(l));
}

// Ищем подходящий набор строк: 3x30 (TD1), 2x36 (TD2), 2x44 (TD3)
// Вторая строка TD3: первые 28 символов (номер, гражданство, даты, пол) надёжны, а хвост
// (необязательное поле и контрольные цифры) OCR часто превращает в кашу из K/L/<.
// Если в хвосте нет ничего, кроме таких символов, считаем личный номер пустым.
function fixTD3Line2(s) {
  if (s.length < 30) return fixLen(s, 44);
  const body = s.slice(28, -1);
  if (/^[<KCLXS]*$/.test(body)) return s.slice(0, 28) + '<'.repeat(15) + s[s.length - 1];
  return fixLen(s, 44);
}

function pickLines(lines) {
  const near = (l, n, tol = 3) => Math.abs(l.length - n) <= tol;
  // TD3: в первой строке OCR часто добавляет мусор после имён, поэтому допуск шире
  for (let i = lines.length - 2; i >= 0; i--) {
    const inRange = (l) => l.length >= 41 && l.length <= 56;
    if (inRange(lines[i]) && inRange(lines[i + 1])) return { type: 'TD3', l: [fixLen(lines[i], 44), fixTD3Line2(lines[i + 1])] };
  }
  for (let i = lines.length - 3; i >= 0; i--) {
    if ([0, 1, 2].every((k) => near(lines[i + k], 30))) return { type: 'TD1', l: [0, 1, 2].map((k) => fixLen(lines[i + k], 30)) };
  }
  for (let i = lines.length - 2; i >= 0; i--) {
    if (near(lines[i], 36, 5) && near(lines[i + 1], 36, 3)) return { type: 'TD2', l: [fixLen(lines[i], 36), fixLen(lines[i + 1], 36)] };
  }
  return null;
}

// Tesseract часто путает заполнитель "<" с K, C, L, X и теряет двойной разделитель "<<".
function parseNames(raw) {
  let s = raw;
  let guessed = false;
  let altSurname = '';
  // 1) отрезаем хвост-заполнитель; если в нём есть буквы, значит OCR ему не доверять
  const m = s.match(/(?:[<KCL]{4,}|(.)\1{3,})$/);
  let unreliable = false;
  if (m) { unreliable = /[^<]/.test(m[0]); s = s.slice(0, m.index); }
  s = s.replace(/<+$/, '');
  const f = (x) => x.replace(/</g, ' ').trim();

  // 2) делим на фамилию и имена по "<<"; всё, что после имён, игнорируем
  let sur, given;
  const parts = s.split('<<');
  if (parts.length >= 2) {
    sur = parts[0];
    given = parts[1];
  } else {
    // разделитель потерян: считаем им первый одиночный "<"
    guessed = true;
    const i = s.indexOf('<');
    if (i > 0) {
      sur = s.slice(0, i); given = s.slice(i + 1);
      // одно из двух "<" разделителя могло прочитаться буквой и прилипнуть к фамилии
      if (/[SKCLE]$/.test(sur) && sur.length > 3) altSurname = sur.slice(0, -1);
    } else { sur = s; given = ''; }
  }

  // 3) чистим хвост имён от «призраков» заполнителя (одиночные X/K/C/L, лишний X на конце)
  let tokens = given.split('<').filter(Boolean);
  const before = tokens.join('<');
  while (tokens.length > 1 && /^[KCLX]+$/.test(tokens[tokens.length - 1])) tokens.pop();
  if (unreliable && tokens.length) {
    const last = tokens.length - 1;
    tokens[last] = tokens[last].replace(/X$/, '') || tokens[last];
  }
  if (tokens.join('<') !== before) guessed = true;
  if (unreliable) guessed = true;
  given = tokens.join(' ');
  if (!given) guessed = true;
  const surTokens = (sur || '').split('<').filter(Boolean);
  const surBefore = surTokens.join('<');
  while (surTokens.length > 1 && /^[KCLX]$/.test(surTokens[surTokens.length - 1])) surTokens.pop();
  if (surTokens.join('<') !== surBefore) guessed = true;
  return { surname: surTokens.join(' '), given, guessed, altSurname };
}

// Форматы номеров документа по странам. A = буква, 9 = цифра. Контрольная цифра
// не различает пары вроде 6/G, 0/A, 1/B (значения отличаются на 10), поэтому формат помогает.
const DOC_PATTERNS = { UKR: { P: 'AA999999' } };
function normDoc(raw, issuer, docType) {
  const pat = DOC_PATTERNS[issuer]?.[docType[0]];
  const s = raw.replace(/<+$/, '');
  if (!pat || s.length !== pat.length) return raw;
  const out = [...s].map((c, i) => (pat[i] === 'A' ? alpha(c) : pat[i] === '9' ? num(c) : c)).join('');
  return out.padEnd(raw.length, '<');
}

function isoDate(yymmdd, kind) {
  if (!/^\d{6}$/.test(yymmdd)) return '';
  const yy = +yymmdd.slice(0, 2), mm = yymmdd.slice(2, 4), dd = yymmdd.slice(4, 6);
  if (+mm < 1 || +mm > 12 || +dd < 1 || +dd > 31) return '';
  const nowYY = new Date().getFullYear() % 100;
  const year = kind === 'dob' ? (yy > nowYY ? 1900 + yy : 2000 + yy) : 2000 + yy;
  return `${year}-${mm}-${dd}`;
}

export function parseMRZ(text) {
  const picked = pickLines(cleanLines(text));
  if (!picked) return null;
  const { type, l } = picked;
  let r; // сырые куски + проверки
  if (type === 'TD3' || type === 'TD2') {
    const a = l[0], b = l[1];
    const doc = normDoc(b.slice(0, 9), alpha(b.slice(10, 13)), a.slice(0, 2)), dob = num(b.slice(13, 19)), exp = num(b.slice(21, 27));
    const compEnd = type === 'TD3' ? 43 : 35;
    const composite = doc + b[9] + num(b.slice(13, 20)) + num(b.slice(21, 28)) + b.slice(28, compEnd);
    r = {
      docType: a.slice(0, 2), issuer: alpha(a.slice(2, 5)), names: a.slice(5),
      docNo: doc, nationality: alpha(b.slice(10, 13)), dob, sex: alpha(b[20]), exp,
      checks: {
        docNo: checkDigit(doc) === val(num(b[9])),
        dob: checkDigit(dob) === val(num(b[19])),
        exp: checkDigit(exp) === val(num(b[27])),
        composite: checkDigit(composite) === val(num(b[compEnd])),
      },
    };
  } else {
    const [a, b, c] = l;
    const doc = normDoc(a.slice(5, 14), alpha(a.slice(2, 5)), a.slice(0, 2)), dob = num(b.slice(0, 6)), exp = num(b.slice(8, 14));
    const composite = doc + a.slice(14, 30) + num(b.slice(0, 7)) + num(b.slice(8, 15)) + b.slice(18, 29);
    r = {
      docType: a.slice(0, 2), issuer: alpha(a.slice(2, 5)), names: c,
      docNo: doc, nationality: alpha(b.slice(15, 18)), dob, sex: alpha(b[7]), exp,
      checks: {
        docNo: checkDigit(doc) === val(num(a[14])),
        dob: checkDigit(dob) === val(num(b[6])),
        exp: checkDigit(exp) === val(num(b[14])),
        composite: checkDigit(composite) === val(num(b[29])),
      },
    };
  }
  const { surname, given, guessed, altSurname } = parseNames(alpha(r.names));
  const sex = r.sex === 'M' || r.sex === 'F' ? r.sex : 'X';
  const checks = r.checks;
  return {
    format: type,
    lines: l,
    fields: {
      surname,
      given_names: given,
      doc_number: r.docNo.replace(/</g, ''),
      nationality: r.nationality,
      issuing_country: r.issuer,
      birth_date: isoDate(r.dob, 'dob'),
      sex,
      expiry_date: isoDate(r.exp, 'exp'),
    },
    // поля, которым нельзя доверять: не прошла контрольная цифра, либо имя пришлось «чинить» эвристикой
    suspect: {
      surname: guessed,
      given_names: guessed,
      doc_number: !checks.docNo,
      birth_date: !checks.dob,
      expiry_date: !checks.exp,
    },
    hints: altSurname ? { surname: altSurname } : {},
    allValid: Object.values(checks).every(Boolean),
  };
}

// Подтверждение имён по визуальной зоне: в тексте, распознанном со всего снимка, латинские
// фамилия и имя обычно встречаются отдельным словом. Если слово из MRZ там не найдено, а
// вариант без лишней буквы в начале или в конце найден, берём его (так отсеиваются
// «призрачные» K, S, L на месте "<").
export function confirmNames(res, visualText) {
  if (!res) return res;
  const vt = visualText.toUpperCase().split(/\r?\n/).filter((l) => !l.includes('<')).join('\n');
  const has = (w) => w.length >= 3 && new RegExp('(^|[^A-Z0-9])' + w + '([^A-Z0-9]|$)').test(vt);
  for (const f of ['surname', 'given_names']) {
    const toks = (res.fields[f] || '').split(' ').filter(Boolean);
    if (!toks.length) continue;
    let allConfirmed = true;
    const out = toks.map((t) => {
      if (has(t)) return t;
      const cands = [];
      if (/^[KCLXS]/.test(t)) cands.push(t.slice(1));
      if (/[SKCLXE]$/.test(t)) cands.push(t.slice(0, -1));
      if (/^[KCLXS]/.test(t) && /[SKCLXE]$/.test(t)) cands.push(t.slice(1, -1));
      const hit = cands.find(has);
      if (hit) return hit;
      allConfirmed = false;
      return t;
    });
    res.fields[f] = out.join(' ');
    if (allConfirmed) res.suspect[f] = false;
  }
  if (!res.suspect.surname && res.hints) delete res.hints.surname;
  return res;
}
