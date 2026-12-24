/** Title and authors out of a file name such as "Surname, Name; Other Author - The title.epub". */

const COMPANY = /^(s\.? ?[al]\.?( ?u\.?)?|inc\.?|ltd\.?|llc|gmbh|jr\.?|sr\.?)$/i;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const list = (s: string, by: string | RegExp) =>
  s
    .split(by)
    .map((x) => x.trim())
    .filter(Boolean);

/** Some sources leave HTML entities in the names: "Ram&#xF3;n". */
function decodeEntities(s: string): string {
  const char = (code: number) => (code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '');
  return s
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => char(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => char(Number(d)))
    .replace(/&amp;/gi, '&');
}

function splitAuthors(part: string): string[] {
  const commas = list(part, ',');
  if (commas.length === 2) {
    const [a, b] = commas as [string, string];
    if (COMPANY.test(b)) return [part.trim()];
    // "Orwell, George" and "Ortega y Gasset, José", but "René Goscinny, Albert Uderzo" are two people.
    if (words(a) === 1 || words(b) === 1) return [`${b} ${a}`];
  }
  return commas.flatMap((name) => {
    // "George Duby y Michelle Perrot" are two people; "José Ortega y Gasset" is one.
    const people = list(name, /\s(?:y|and|&)\s/i);
    return people.every((p) => words(p) > 1) ? people : [name];
  });
}

/** "RAMÓN DE LA CRUZ" → "Ramón de la Cruz"; names with any small letter stay as they are. */
function calm(name: string): string {
  if (name !== name.toUpperCase() || !/\p{L}{3}/u.test(name)) return name;
  return name
    .toLowerCase()
    .replace(/\p{L}+/gu, (w, at: number) =>
      at > 0 && /^(de|del|la|las|los|y|e|of|the|von|van|di|da)$/.test(w)
        ? w
        : w[0]!.toUpperCase() + w.slice(1),
    );
}

export function parseAuthors(s: string): string[] {
  const parts = list(s, ';');
  // "Foucault;Michel;Morey Farré;Miguel": surnames and names, all separated alike.
  if (parts.length >= 4 && parts.length % 2 === 0 && words(parts[0]!) === 1) {
    return parts.flatMap((surname, i) => (i % 2 ? [] : [`${parts[i + 1]} ${surname}`]));
  }
  const seen = new Set<string>();
  return parts
    .flatMap(splitAuthors)
    .map((a) => calm(a.replace(/\s+/g, ' ').trim()))
    .filter((a) => /[\p{L}\p{N}]/u.test(a) && !seen.has(a) && seen.add(a));
}

/** Drive and most tools do not allow ":" or "?" in a name and leave "-" instead. */
function restoreMarks(title: string): string {
  const t = title.replace(/(?<=[^\s-])- (?=\S)/g, (m, at: number) =>
    // Not the closing dash of an aside: "arte -bárbaro- y prerrománico".
    /(^|\s)-\S[^-]*$/.test(title.slice(0, at)) ? m : title[at + 2] === '(' ? ' ' : ': ',
  );
  return t.startsWith('¿') && !t.includes('?') ? t.replace(/-$/, '?') : t;
}

/** `fileName` without its extension. Without " - " it is all title: a missing author beats a wrong one. */
export function parseName(fileName: string): { title: string; authors: string[] } {
  const name = decodeEntities(fileName.normalize('NFC'));
  const clean = (/\s/.test(name) ? name : name.replace(/_/g, ' ')).replace(/\s+/g, ' ').trim();
  const dash = / [-–—] /.exec(clean);
  const title = (dash ? clean.slice(dash.index + 3) : clean).trim();
  return {
    title: restoreMarks(title) || fileName,
    authors: dash ? parseAuthors(clean.slice(0, dash.index)) : [],
  };
}
