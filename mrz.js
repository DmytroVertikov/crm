// mrz.js — разбор машиночитаемой зоны (MRZ) документов ICAO 9303: TD3 (паспорт), TD2, TD1 (ID-карта).
// Без зависимостей. Проверяет контрольные цифры и сообщает, какие поля сомнительны.

const W = [7, 3, 1];
const val = (c) => (c === '<' ? 0 : c >= '0' && c <= '9' ? +c : c.charCodeAt(0) - 55);
const checkDigit = (s) => [...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10;

// Типичные ошибки OCR: в числовых полях буквы -> цифры, в буквенных цифры -> буквы
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };
const TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B' };
const num = (s) => [...s].map((c) => TO_DIGIT[c] ?? c).join('');
const alpha = (s) => [...s].map((c) => TO_ALPHA[c] ?? c).join('');

const fit = (s, n) => (s.length >= n ? s.slice(0, n) : s.padEnd(n, '<'));

function cleanLines(text) {
  return text
    .toUpperCase()
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, '').replace(/[«‹〈]/g, '<').replace(/[^A-Z0-9<]/g, '<'))
    .filter((l) => l.length >= 28 && /</.test(l));
}

// Ищем подходящий набор строк: 3x30 (TD1), 2x36 (TD2), 2x44 (TD3)
function pickLines(lines) {
  const near = (l, n) => Math.abs(l.length - n) <= 3;
  for (let i = lines.length - 2; i >= 0; i--) {
    if (near(lines[i], 44) && near(lines[i + 1], 44)) return { type: 'TD3', l: [fit(lines[i], 44), fit(lines[i + 1], 44)] };
  }
  for (let i = lines.length - 3; i >= 0; i--) {
    if ([0, 1, 2].every((k) => near(lines[i + k], 30))) return { type: 'TD1', l: [0, 1, 2].map((k) => fit(lines[i + k], 30)) };
  }
  for (let i = lines.length - 2; i >= 0; i--) {
    if (near(lines[i], 36) && near(lines[i + 1], 36)) return { type: 'TD2', l: [fit(lines[i], 36), fit(lines[i + 1], 36)] };
  }
  return null;
}

function parseNames(s) {
  const [sur, ...rest] = s.replace(/<+$/, '').split('<<');
  const f = (x) => x.replace(/</g, ' ').trim();
  return { surname: f(sur || ''), given: f(rest.join(' ')) };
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
    const doc = b.slice(0, 9), dob = num(b.slice(13, 19)), exp = num(b.slice(21, 27));
    const compEnd = type === 'TD3' ? 43 : 35;
    const composite = b.slice(0, 10) + num(b.slice(13, 20)) + num(b.slice(21, 28)) + b.slice(28, compEnd);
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
    const doc = a.slice(5, 14), dob = num(b.slice(0, 6)), exp = num(b.slice(8, 14));
    const composite = a.slice(5, 30) + num(b.slice(0, 7)) + num(b.slice(8, 15)) + b.slice(18, 29);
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
  const { surname, given } = parseNames(alpha(r.names));
  const sex = r.sex === 'M' || r.sex === 'F' ? r.sex : 'X';
  const checks = r.checks;
  return {
    format: type,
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
    // какие поля НЕ прошли контрольную цифру (имена контрольной цифры не имеют)
    suspect: {
      doc_number: !checks.docNo,
      birth_date: !checks.dob,
      expiry_date: !checks.exp,
    },
    allValid: Object.values(checks).every(Boolean),
  };
}
