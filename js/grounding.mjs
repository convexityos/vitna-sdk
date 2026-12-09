// Grounding check for an answer written from Vitna Search evidence. A model
// writes the answer from the verbatim passages /v1/research returns and cites
// them; this decides, segment by segment, whether each one is supported by the
// passages it cites. It reads tokens, not meaning: it confirms that what a
// segment states (numbers, dates, quotations, names and enough of its content
// words) occurs in the cited passages. It cannot tell a negated, reversed or
// role-swapped claim from the original, because those reuse the same words.
// docs/search/grounding.md has the contract, the measured precision and
// recall, and those limits.
//
// Deterministic, with no model, network, I/O or imports, so the file can be
// vendored unchanged into the JavaScript SDK and ported line for line to the
// Python one.

// Chosen by `npm run search:grounding-evaluate` on the development packs of
// grounding-fixture.mjs, never on the held-out packs; a test keeps the two equal.
export const GROUNDING_MIN_OVERLAP = 0.45;
export const GROUNDING_REASONS = Object.freeze(["missing_citation", "unknown_citation", "invalid_citation",
  "unsupported_number", "unsupported_quote", "unsupported_name", "low_overlap"]);

const MAX_ANSWER_CHARACTERS = 200_000, MAX_SEGMENTS = 2_000, MAX_CITATIONS = 1_000, MAX_PASSAGE_POINTS = 100_000;
// Headings, list lead-ins and a closing sentence make no claim of their own only while short.
const MAX_STRUCTURAL_WORDS = 20;
const fault = (code, message) => Object.assign(new Error(message ?? code), { code });
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => Array.isArray(value) ? value : [];

const STOPWORDS = new Set(`a about above according across after afterwards again against ago all almost along already also although always am
among amongst an and another any anyone anything approximately are around as at away back be became because become becomes been before behind
being below beside besides between beyond both but by can cannot circa could did do does doing done down during each either else enough
especially etc even ever every few for from further furthermore had has have having he hence her here hers herself him himself his how however i
if in including indeed instead into is it its itself just least less like likely lot lots many may me meanwhile might mine more moreover most mostly
much must my myself namely nearly neither never nevertheless no nobody none nor not nothing now of off often on once one only onto or other others
otherwise our ours ourselves out over own per perhaps quite rather really roughly same several shall she should since so some somebody someone
something sometimes somewhat still such than that the their theirs them themselves then thence there thereafter thereby therefore these they this
those though through throughout thus to together too toward towards under unless until up upon us usually very via was we well were what whatever
when whence whenever where whereas whereby wherever whether which while who whoever whom whose why will with within without would yet you your
yours yourself yourselves
overall summary short sum conclusion briefly essentially basically generally ultimately altogether hope helps help note worth noting thanks thank please
source sources passage passages evidence says said states stated notes noted reports reported describes described mentions mentioned explains
explained writes wrote cites cited
don doesn didn isn aren wasn weren won wouldn couldn shouldn hasn haven hadn ll ve re`.split(/\s+/));
const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
const MONTHS = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const CALENDAR = new Set([...Object.keys(MONTHS), "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
const CONNECTORS = new Set(["of", "the", "de", "la", "le", "du", "da", "di", "del", "della", "van", "von", "der", "den", "y", "al", "bin", "ibn"]);
const ABBREVIATIONS = new Set("al approx ca cf co corp dept dr eg esp est etc fig figs gen gov ie inc jr lt ltd mr mrs ms mt no nos pp prof rep sen sr st vol vols vs".split(" "));
const CURRENCIES = { "$": "$", "us$": "$", usd: "$", dollar: "$", dollars: "$", "c$": "C$", "a$": "A$", "€": "€", eur: "€", euro: "€", euros: "€",
  "£": "£", gbp: "£", sterling: "£", "¥": "¥", jpy: "¥", yen: "¥", "₹": "₹", inr: "₹", rupee: "₹", rupees: "₹", chf: "CHF" };
const LETTERS = { "ł": "l", "ø": "o", "đ": "d", "ħ": "h", "ı": "i", "ß": "ss", "æ": "ae", "œ": "oe", "þ": "th", "ð": "d" };

/** NFKC, lower case, diacritics and letter variants folded, typographic apostrophes made plain. */
export function fold(text) {
  return text.normalize("NFKC").toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "")
    .replace(/[łøđħıßæœþð]/g, (letter) => LETTERS[letter]).replace(/[‘’ʼ]/g, "'");
}

/** Folded words in order, possessive 's dropped; the unit quotes and names are matched in. */
export function wordsOf(text) {
  return fold(text).replace(/([\p{L}\p{N}])'s(?![\p{L}\p{N}])/gu, "$1").match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Strip trailing lowercase plural 's' from uppercase acronyms before folding
// (e.g. "APIs" -> "API", "URIs" -> "URI", "CLIs" -> "CLI") so acronyms ending
// in "I" do not collide with singular "-is" words like "axis" or "basis".
const ACRONYM_PLURAL = /(^|[^\p{L}\p{N}])(\p{Lu}{2,})s(?![\p{L}\p{N}])/gu;
const stripAcronymPlural = (text) => text.replace(ACRONYM_PLURAL, "$1$2");
const stemsOf = (text) => wordsOf(stripAcronymPlural(text)).map(stem);

/** A light suffix stripper, the same on both sides, so "spans" meets "spanning" and "released" meets "releases". */
export function stem(word) {
  if (word.length <= 3 || /\d/.test(word)) return word;
  let w = word;
  if (/[^aeiou]ies$/.test(w) || /[^aeiou]ied$/.test(w)) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith("sses")) w = w.slice(0, -2);
  else if (w.endsWith("s") && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.endsWith("ing") && /[aeiouy]/.test(w.slice(0, -3)) && w.length > 4) w = w.slice(0, -3);
  else if (w.endsWith("ed") && /[aeiouy]/.test(w.slice(0, -2)) && w.length > 3) w = w.slice(0, -2);
  if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(?:ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  if (w.endsWith("ly") && w.length > 5) w = w.slice(0, -2);
  if (w.endsWith("e") && w.length > 2) w = w.slice(0, -1);
  return w;
}

const contentWord = (word) => word.length > 1 && /\p{L}/u.test(word) && !/\d/.test(word) && !STOPWORDS.has(word)
  && !(word in UNITS) && !(word in TENS) && !(word in SCALES) && !CALENDAR.has(word);

function containsSequence(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  outer: for (let at = haystack.indexOf(needle[0]); at !== -1 && at <= haystack.length - needle.length; at = haystack.indexOf(needle[0], at + 1)) {
    for (let offset = 1; offset < needle.length; offset++) if (haystack[at + offset] !== needle[offset]) continue outer;
    return true;
  }
  return false;
}

const canonical = (value) => Number(value.toPrecision(12));
const significant = (digits) => {
  const plain = digits.replace(/[,. ]/g, "").replace(/^0+/, "");
  return Math.max(1, (digits.includes(".") ? plain : plain.replace(/0+$/, "")).length);
};
const HEDGE = /(?:\b(?:about|around|roughly|approximately|approx\.?|nearly|almost|some|circa|close to)\s+|~\s?)$/i;
// What precedes a figure is read from a short window, so a long passage stays linear.
const hedged = (text, at) => HEDGE.test(text.slice(Math.max(0, at - 24), at));

function numerals(text) {
  const found = [];
  for (const match of text.matchAll(/\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d{1,3}(?: \d{3}){2,}(?!\d)(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const before = text.slice(Math.max(0, match.index - 8), match.index);
    if (/[\p{L}\p{N}_]$/u.test(before) || /\d[.,]$/.test(before)) continue;
    const prefix = /(US\$|C\$|A\$|[$€£¥₹]|\b(?:USD|EUR|GBP|JPY|INR|CHF)\s?)$/.exec(before);
    let currency = prefix ? CURRENCIES[prefix[1].trim().toLowerCase()] : null, kind = "number", scale = 1, consumed = 0, tail;
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    if ((tail = /^\s?(?:%|percent\b|per\s?cent\b)/i.exec(after))) { kind = "percent"; consumed = tail[0].length; }
    else {
      if ((tail = /^\s?(thousand|million|billion|trillion)\b/i.exec(after))) { scale = SCALES[tail[1].toLowerCase()]; consumed = tail[0].length; }
      else if (currency && (tail = /^\s?(k|m|mn|bn|b|tn)\b/i.exec(after))) {
        scale = { k: 1e3, m: 1e6, mn: 1e6, b: 1e9, bn: 1e9, tn: 1e12 }[tail[1].toLowerCase()]; consumed = tail[0].length;
      }
      const word = /^\s?(dollars?|euros?|sterling|yen|rupees?|usd|eur|gbp|jpy|inr|chf)\b/i.exec(after.slice(consumed));
      if (word) { currency ??= CURRENCIES[word[1].toLowerCase()]; consumed += word[0].length; }
      if (currency) kind = "money";
    }
    const start = match.index - (prefix ? prefix[0].length : 0), end = match.index + match[0].length + consumed;
    found.push({ kind, currency, value: canonical(Number(match[0].replace(/[, ]/g, "")) * scale), digits: significant(match[0]),
      hedged: hedged(text, start), text: text.slice(start, end).trim(), start, end });
  }
  return found;
}

function wordNumbers(text) {
  const tokens = [...text.matchAll(/[A-Za-z]+/g)].map((match) => ({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length }));
  const joined = (left, right) => /^(?:\s+|-)$/.test(text.slice(tokens[left].end, tokens[right].start));
  const numeric = (at) => tokens[at] && (tokens[at].word in UNITS || tokens[at].word in TENS || tokens[at].word in SCALES
    || tokens[at].word === "a" && tokens[at + 1]?.word in SCALES && joined(at, at + 1));
  const found = [];
  for (let at = 0; at < tokens.length; at++) {
    if (!numeric(at) || tokens[at].word in SCALES) continue;
    let end = at;
    // "and" joins only after a scale, as in "one hundred and five"; "two and three" stays two numbers.
    while (end + 1 < tokens.length && joined(end, end + 1) && (numeric(end + 1)
      || tokens[end + 1].word === "and" && tokens[end].word in SCALES && numeric(end + 2) && joined(end + 1, end + 2))) end++;
    const words = tokens.slice(at, end + 1).map((token) => token.word);
    // A lone "one" is usually a pronoun or "one of"; it counts as a number when it names a quantity.
    if (words.length === 1 && words[0] === "one" && (/^(?:of|another|or|by|and)$/.test(tokens[end + 1]?.word ?? "")
      || /^(?:no|any|every|each|this|that|which|the|some)$/.test(tokens[at - 1]?.word ?? ""))) { at = end; continue; }
    let total = 0, group = 0;
    for (const word of words) {
      if (word === "a") group = 1;
      else if (word in UNITS) group += UNITS[word];
      else if (word in TENS) group += TENS[word];
      else if (word === "hundred") group = (group || 1) * 100;
      else if (word in SCALES) { total += (group || 1) * SCALES[word]; group = 0; }
    }
    const value = total + group, after = text.slice(tokens[end].end, tokens[end].end + 16);
    const percent = /^\s?(?:%|percent\b|per\s?cent\b)/i.exec(after), money = !percent && /^\s?(dollars?|euros?|sterling|yen|rupees?)\b/i.exec(after);
    found.push({ kind: percent ? "percent" : money ? "money" : "number", currency: money ? CURRENCIES[money[1].toLowerCase()] : null, value,
      digits: significant(String(value)), hedged: hedged(text, tokens[at].start), text: text.slice(tokens[at].start, tokens[end].end), start: tokens[at].start, end: tokens[end].end });
    at = end;
  }
  return found;
}

const MONTH = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const month = (name) => MONTHS[name.toLowerCase()];
const DATE_PATTERNS = [
  [new RegExp("\\b(\\d{4})-(\\d{2})-(\\d{2})\\b", "g"), (m) => ({ y: +m[1], m: +m[2], d: +m[3] })],
  [new RegExp(`\\b${DAY}\\s+(?:of\\s+)?${MONTH},?\\s+(\\d{4})\\b`, "g"), (m) => ({ y: +m[3], m: month(m[2]), d: +m[1] })],
  [new RegExp(`\\b${MONTH}\\s+${DAY},?\\s+(\\d{4})\\b`, "g"), (m) => ({ y: +m[3], m: month(m[1]), d: +m[2] })],
  [new RegExp(`\\b${MONTH},?\\s+(\\d{4})\\b`, "g"), (m) => ({ y: +m[2], m: month(m[1]), d: null })],
  [new RegExp(`\\b${DAY}\\s+(?:of\\s+)?${MONTH}`, "g"), (m) => ({ y: null, m: month(m[2]), d: +m[1] })],
  [new RegExp(`\\b${MONTH}\\s+${DAY}\\b`, "g"), (m) => ({ y: null, m: month(m[1]), d: +m[2] })],
];

function dates(text) {
  const found = [];
  for (const [pattern, read] of DATE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length, date = read(match);
      if (found.some((other) => other.start < end && start < other.end) || !(date.m >= 1 && date.m <= 12)
        || date.d !== null && !(date.d >= 1 && date.d <= 31) || date.y !== null && !(date.y >= 1000 && date.y <= 2999)) continue;
      found.push({ ...date, text: match[0].trim(), start, end });
    }
  }
  return found;
}

/** Numbers, percentages, money amounts, years and dates in a text. A claim's date parts are read as the date, not again as numbers. */
export function numericFacts(text, { claim = false } = {}) {
  const normal = text.normalize("NFKC"), found = dates(normal);
  const masked = claim ? found.reduce((value, date) => value.slice(0, date.start) + " ".repeat(date.end - date.start) + value.slice(date.end), normal) : normal;
  return { dates: found, numbers: [...numerals(masked), ...wordNumbers(masked)].sort((left, right) => left.start - right.start) };
}

function numberSupported(fact, passages) {
  return passages.some((passage) => passage.facts.numbers.some((other) => {
    if (fact.kind === "percent" && other.kind !== "percent" || fact.kind === "money" && (other.kind !== "money" || other.currency !== fact.currency)) return false;
    // A hedged figure ("about 40%") may round the passage's figure to its own precision, and only then.
    return other.value === fact.value || fact.hedged && canonical(Number(other.value.toPrecision(fact.digits))) === fact.value;
  }));
}

// A date is supported by one at least as specific; a passage's "12 March" with
// its year written elsewhere in the passage supports "12 March 2021".
function dateSupported(date, passages) {
  return passages.some((passage) => passage.facts.dates.some((other) => other.m === date.m
    && (date.d === null || other.d === date.d)
    && (date.y === null || other.y === date.y || other.y === null && passage.facts.numbers.some((number) => number.value === date.y))));
}

// No lookbehind anywhere in this file, so it also parses in browsers older than Safari 16.4.
const QUOTES = [/"([^"\n]{1,500})"/g, /“([^”\n]{1,500})”/g, /«([^»\n]{1,500})»/g, /‘([^‘’\n]{1,500}?)’(?!\p{L})/gu, /(?:^|[^\p{L}\p{N}])'([^'\n]{1,500}?)'(?![\p{L}\p{N}])/gu];

/** The quoted strings in a text that hold at least one word. */
export function quotedStrings(text) {
  const found = [];
  for (const pattern of QUOTES) for (const match of text.matchAll(pattern)) if (wordsOf(match[1]).length) found.push(match[1].trim());
  return found;
}

const TOKEN = /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu;
const capitalised = (token) => /^\p{Lu}/u.test(token) || /^\p{Ll}+\p{Lu}/u.test(token);
const bare = (token) => fold(token).replace(/'s$/, "");

/** Tokens with whether each one opens a sentence or clause, where a capital says nothing about a name. */
function tokens(text) {
  const found = [];
  for (const match of text.matchAll(TOKEN)) {
    const previous = found.at(-1), gap = previous ? text.slice(previous.end, match.index) : "";
    found.push({ token: match[0], start: match.index, end: match.index + match[0].length, gap, initial: !previous || /[.:;!?"“‘—–•]/.test(gap) });
  }
  return found;
}

/** Folded words written capitalised inside a sentence of the evidence: the pack's own proper nouns. */
function properNouns(passages) {
  const known = new Set();
  for (const passage of passages) for (const token of tokens(passage.text)) if (!token.initial && capitalised(token.token)) known.add(bare(token.token));
  return known;
}

/**
 * Capitalised names: runs of capitalised words, with "of", "de", "van" and the
 * like between them. A sentence's first word joins a run only when the
 * evidence writes it capitalised mid-sentence too, or when it starts a longer
 * run and is not an ordinary word of the cited passages.
 */
export function capitalisedNames(text, { known = new Set(), supportWords = new Set() } = {}) {
  const runs = [];
  let run = [];
  const flush = () => {
    while (run.length && !capitalised(run.at(-1).token)) run.pop();
    if (run.length && run[0].initial) {
      const head = bare(run[0].token);
      if (STOPWORDS.has(head) || !known.has(head) && (run.length === 1 || supportWords.has(head))) run.shift();
      while (run.length && !capitalised(run[0].token)) run.shift();
    }
    if (run.length) runs.push(run.map((token) => token.token).join(" "));
    run = [];
  };
  for (const token of tokens(text.normalize("NFKC"))) {
    const folded = bare(token.token), joins = run.length && /^\s+$/.test(token.gap) && !token.initial;
    if (capitalised(token.token) && /\p{L}/u.test(token.token) && folded !== "i" && !CALENDAR.has(folded)) {
      if (!joins) flush();
      run.push(token);
    } else if (joins && CONNECTORS.has(folded)) run.push(token);
    else flush();
  }
  flush();
  return runs;
}

const BRACKET = /\[([^[\]\n]{1,200})\](?!\()/g;
function markerIds(inner, knownIds) {
  const parts = inner.split(/\s*[,;]\s*/).map((part) => part.trim());
  return parts.every((part) => knownIds.has(part) || /^[A-Za-z]{0,16}\d{1,6}(?:\s*[-–]\s*[A-Za-z]{0,16}\d{1,6})?$/.test(part)) ? parts : null;
}

function citationsIn(raw, knownIds) {
  const ids = [];
  for (const match of raw.matchAll(BRACKET)) for (const id of markerIds(match[1], knownIds) ?? []) if (!ids.includes(id)) ids.push(id);
  return ids;
}

function clean(raw, knownIds) {
  return raw.replace(BRACKET, (whole, inner) => markerIds(inner, knownIds) ? "" : whole)
    .replace(/\[([^[\]\n]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*|__|`/g, "")
    .replace(/\s+([.,;:!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

function splitSentences(text, knownIds) {
  const sentences = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?…]+["'”’)]*/g)) {
    let end = match.index + match[0].length, markers = 0;
    for (let next; (next = /^\s*\[([^[\]\n]{1,200})\](?!\()/.exec(text.slice(end))) && markerIds(next[1], knownIds);) { end += next[0].length; markers++; }
    const rest = text.slice(end), following = rest.trimStart();
    if (rest && !/^\s/.test(rest)) continue;
    if (following && !markers) {
      if (!/^[\p{Lu}\p{N}"'“‘([]/u.test(following)) continue;
      const word = /(?:^|[\s(])(\p{L}[\p{L}.]*)$/u.exec(text.slice(start, match.index))?.[1];
      if (match[0][0] === "." && word && (ABBREVIATIONS.has(word.toLowerCase().replaceAll(".", "")) || /^\p{L}$/u.test(word) || /^(?:\p{L}\.)+\p{L}$/u.test(word))) continue;
    }
    if (text.slice(start, end).trim()) sentences.push(text.slice(start, end).trim());
    start = end;
  }
  if (text.slice(start).trim()) sentences.push(text.slice(start).trim());
  return sentences;
}

const LIST_ITEM = /^([-*+•]|\d{1,3}[.)])\s+(.*)$/;

// What a model answers, alone, when the passages do not answer the question.
export const INSUFFICIENT_EVIDENCE = "INSUFFICIENT_EVIDENCE";
const abstains = (text) => typeof text === "string" && /^[\s`*_"'“”]*INSUFFICIENT_EVIDENCE[\s`*_"'“”.]*$/.test(text);

function parse(text, knownIds) {
  if (typeof text !== "string") throw fault("grounding_invalid_answer", "the answer must be text or a segment list");
  if (text.length > MAX_ANSWER_CHARACTERS) throw fault("grounding_invalid_answer", `answers are limited to ${MAX_ANSWER_CHARACTERS} characters`);
  if (abstains(text)) return [];
  const blocks = [];
  let current = null, fenced = false;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) { fenced = !fenced; current = null; continue; }
    if (!trimmed || !fenced && /^(?:[-*_]\s*){3,}$/.test(trimmed)) { current = null; continue; }
    let match;
    if (!fenced && ((match = /^(#{1,6})\s+(.*?)\s*#*$/.exec(trimmed)) || (match = /^(\*\*|__)([^*_]+?)\1:?$/.exec(trimmed)) && !/[.!?]$/.test(match[2]))) {
      blocks.push({ kind: "heading", prefix: match[1].startsWith("#") ? `${match[1]} ` : "", text: match[1].startsWith("#") ? match[2] : trimmed }); current = null;
    } else if (!fenced && (match = LIST_ITEM.exec(trimmed))) { current = { kind: "item", prefix: `${match[1]} `, text: match[2] }; blocks.push(current); }
    else if (current) current.text += ` ${trimmed}`;
    else { current = { kind: "paragraph", prefix: "", text: trimmed }; blocks.push(current); }
  }
  const segments = [];
  for (const [block, { kind, prefix, text: body }] of blocks.entries()) {
    for (const raw of kind === "heading" ? [body] : splitSentences(body, knownIds)) {
      const ids = citationsIn(raw, knownIds), cleaned = clean(raw, knownIds);
      // A sentence that is only markers ("... flour. [c3]" on its own line) cites for the one before it.
      if (!/[\p{L}\p{N}]/u.test(cleaned) && segments.length) {
        const last = segments.at(-1);
        for (const id of ids) if (!last.citationIds.includes(id)) last.citationIds.push(id);
        continue;
      }
      if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
      segments.push({ text: cleaned, citationIds: ids, kind: kind === "heading" ? "heading" : kind === "item" ? "item" : "sentence", block, prefix });
      if (segments.length > MAX_SEGMENTS) throw fault("grounding_invalid_answer", `answers are limited to ${MAX_SEGMENTS} segments`);
    }
  }
  return segments;
}

/**
 * Markdown answer text with inline [c1], [c1, c3] or [c1][c2] markers, as
 * segments {text, citationIds, kind} in order, markers removed from the text:
 * each heading, and each sentence of a paragraph or list item; kind is
 * "heading", "item" or "sentence". Markers after a sentence's full stop belong
 * to that sentence. With `knownIds`, a bracket holding those ids is a marker
 * whatever their shape. An answer that is only INSUFFICIENT_EVIDENCE parses
 * to no segments.
 */
export function parseCitedAnswer(text, { knownIds = new Set() } = {}) {
  return parse(text, knownIds).map(({ text: body, citationIds, kind }) => ({ text: body, citationIds, kind }));
}

function readSegments(answer, knownIds) {
  if (typeof answer === "string") return parse(answer, knownIds);
  if (!Array.isArray(answer) || answer.length > MAX_SEGMENTS) throw fault("grounding_invalid_answer", "the answer must be text or a segment list");
  if (answer.length === 1 && abstains(answer[0]?.text)) return [];
  let block = -1, previous = null;
  return answer.map((segment) => {
    if (!isRecord(segment) || typeof segment.text !== "string" || segment.text.length > MAX_ANSWER_CHARACTERS
      || segment.citationIds !== undefined && (!Array.isArray(segment.citationIds) || segment.citationIds.some((id) => typeof id !== "string"))) {
      throw fault("grounding_invalid_answer", "each segment needs text and, optionally, a list of citation ids");
    }
    const trimmed = segment.text.trim(), heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(trimmed), item = !heading && LIST_ITEM.exec(trimmed);
    const kind = segment.kind === "heading" || heading ? "heading" : item ? "item" : "sentence";
    if (kind !== "sentence" || previous !== "sentence") block++;
    previous = kind;
    const body = heading ? heading[2] : item ? item[2] : trimmed, ids = [...new Set([...(segment.citationIds ?? []), ...citationsIn(body, knownIds)])];
    return { text: clean(body, knownIds), citationIds: ids, kind, block, prefix: heading ? `${heading[1]} ` : item ? `${item[1]} ` : "" };
  });
}

/**
 * The passages of a /v1/research response by citation id. Each citation must
 * name a listed source, count offsets in Unicode code points, and quote a
 * passage whose length matches its offsets (and, when the source carries its
 * text, whose slice it is). A citation failing any of that is kept with a
 * reason, so a segment citing it is refused rather than checked against it.
 */
export function readEvidence(evidence) {
  if (!isRecord(evidence) || !Array.isArray(evidence.citations) || !Array.isArray(evidence.sources)) {
    throw fault("grounding_invalid_evidence", "evidence must be a /v1/research response with sources and citations");
  }
  if (evidence.citations.length > MAX_CITATIONS) throw fault("grounding_invalid_evidence", `evidence is limited to ${MAX_CITATIONS} citations`);
  const sources = new Map(evidence.sources.filter((source) => isRecord(source) && typeof source.id === "string").map((source) => [source.id, source]));
  const quoted = new Map();
  const quote = (entry) => {
    if (!isRecord(entry) || typeof entry.text !== "string") return;
    for (const id of list(entry.citationIds)) if (typeof id === "string") (quoted.get(id) ?? quoted.set(id, new Set()).get(id)).add(entry.text);
  };
  list(evidence.overview).forEach(quote);
  for (const section of list(evidence.sections)) if (isRecord(section)) list(section.passages).forEach(quote);
  list(evidence.passages).forEach(quote);
  const counts = new Map();
  for (const citation of evidence.citations) if (isRecord(citation) && typeof citation.id === "string") counts.set(citation.id, (counts.get(citation.id) ?? 0) + 1);
  const citations = new Map();
  for (const citation of evidence.citations) {
    if (!isRecord(citation) || typeof citation.id !== "string" || !citation.id) throw fault("grounding_invalid_evidence", "every citation needs a string id");
    const texts = new Set(quoted.get(citation.id));
    if (typeof citation.text === "string") texts.add(citation.text);
    const [text] = texts, { start, end } = citation, source = sources.get(citation.sourceId);
    const reason = counts.get(citation.id) > 1 ? "duplicate_id"
      : citation.offsetUnit !== "unicode_code_points" ? "offset_unit"
        : !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ? "offsets"
          : !source ? "unknown_source"
            : !texts.size ? "missing_text"
              : texts.size > 1 ? "conflicting_text"
                : end - start > MAX_PASSAGE_POINTS ? "too_long"
                  : [...text].length !== end - start ? "length_mismatch"
                    : typeof source.text === "string" && [...source.text].slice(start, end).join("") !== text ? "source_text_mismatch" : null;
    citations.set(citation.id, reason ? { id: citation.id, reason } : { id: citation.id, sourceId: citation.sourceId, start, end, text });
  }
  const passages = [...citations.values()].filter((citation) => !citation.reason);
  for (const passage of passages) {
    passage.words = wordsOf(passage.text); passage.stems = stemsOf(passage.text);
    passage.stemSet = new Set(passage.stems); passage.facts = numericFacts(passage.text);
  }
  return { citations, passages, known: properNouns(passages),
    invalid: [...citations.values()].filter((citation) => citation.reason).map(({ id, reason }) => ({ id, reason })) };
}

function contentStems(text) {
  const stems = new Map();
  for (const word of wordsOf(stripAcronymPlural(text))) if (contentWord(word) && !stems.has(stem(word))) stems.set(stem(word), word);
  return stems;
}

/** Every specific check against one support set; the overlap ratio is reported, not judged. */
function inspect(segment, support, known) {
  const details = [], heading = segment.kind === "heading";
  const facts = numericFacts(segment.text, { claim: true });
  for (const date of facts.dates) if (!dateSupported(date, support)) details.push({ reason: "unsupported_number", text: date.text });
  for (const number of facts.numbers) if (!numberSupported(number, support)) details.push({ reason: "unsupported_number", text: number.text });
  for (const quoted of quotedStrings(segment.text)) {
    const needle = wordsOf(quoted);
    if (!support.some((passage) => containsSequence(passage.words, needle))) details.push({ reason: "unsupported_quote", text: quoted });
  }
  const supportWords = new Set(support.flatMap((passage) => passage.words));
  // A heading is written in title case, so its capitals do not mark names.
  for (const name of heading ? [] : capitalisedNames(segment.text, { known, supportWords })) {
    const needle = stemsOf(name);
    if (!support.some((passage) => containsSequence(passage.stems, needle))) details.push({ reason: "unsupported_name", text: name });
  }
  const stems = contentStems(segment.text), unmatched = [...stems].filter(([word]) => !support.some((passage) => passage.stemSet.has(word)));
  return { details, specific: facts.dates.length + facts.numbers.length > 0 || quotedStrings(segment.text).length > 0,
    overlap: stems.size ? (stems.size - unmatched.length) / stems.size : null, unmatched: unmatched.map(([, word]) => word) };
}

const reasonsOf = (details) => GROUNDING_REASONS.filter((reason) => details.some((detail) => detail.reason === reason));
const round = (value) => value === null ? null : Math.round(value * 10_000) / 10_000;

/**
 * Whether each segment of `answer` is supported by the evidence it cites.
 *
 * `evidence` is a /v1/research response, or several merged with their ids
 * kept unique (`sources`, `citations`, and the quoted passages in `overview`
 * and `sections`). `answer` is Markdown text with inline [c1] markers, or a
 * list of {text, citationIds}. A claim must cite at least one id in the
 * evidence and no unknown or invalid one; every number, date, quotation and
 * capitalised name it states must occur in a passage it cites; and the share
 * of its content words found there must reach `minOverlap`. A heading, a list
 * lead-in ending in a colon, a phrase with no content word, and a short
 * closing sentence restating what the answer already cited make no claim of
 * their own: they need no citation, but a number, quotation or name in one
 * must still occur in the evidence. An answer that is only
 * INSUFFICIENT_EVIDENCE has no segments and abstains.
 */
export function verifyAnswer(evidence, answer, { minOverlap = GROUNDING_MIN_OVERLAP } = {}) {
  if (typeof minOverlap !== "number" || !(minOverlap >= 0 && minOverlap <= 1)) {
    throw fault("grounding_invalid_options", "minOverlap must be a number from 0 to 1");
  }
  const pack = readEvidence(evidence), segments = readSegments(answer, new Set(pack.citations.keys()));
  const results = [], usedBySupported = new Set();
  for (const [index, segment] of segments.entries()) {
    const ids = segment.citationIds, words = wordsOf(segment.text).length;
    const cited = ids.map((id) => pack.citations.get(id)).filter((citation) => citation && !citation.reason);
    const citationDetails = [...ids.filter((id) => !pack.citations.has(id)).map((id) => ({ reason: "unknown_citation", text: id })),
      ...ids.filter((id) => pack.citations.get(id)?.reason).map((id) => ({ reason: "invalid_citation", text: id }))];
    let kind = segment.kind, claim = true, details, overlap = null;
    if (kind === "heading" && words <= MAX_STRUCTURAL_WORDS || !ids.length && words <= MAX_STRUCTURAL_WORDS
      && (/:$/.test(segment.text) || !contentStems(segment.text).size && !inspect(segment, pack.passages, pack.known).specific)) {
      // Structural text is held to the cited passages, or to the whole pack when it cites none.
      const support = cited.length ? cited : pack.passages, found = inspect(segment, support, pack.known);
      if (kind !== "heading") kind = /:$/.test(segment.text) ? "lead_in" : "connective";
      claim = false; details = [...citationDetails, ...found.details];
    } else if (!ids.length) {
      const earlier = [...usedBySupported].map((id) => pack.citations.get(id));
      const found = index === segments.length - 1 && words <= MAX_STRUCTURAL_WORDS && earlier.length ? inspect(segment, earlier, pack.known) : null;
      if (found && !found.details.length && (found.overlap ?? 1) >= minOverlap) { kind = "closing"; claim = false; details = []; overlap = found.overlap; }
      else details = [{ reason: "missing_citation", text: "" }];
    } else if (!cited.length) details = citationDetails;
    else {
      const found = inspect(segment, cited, pack.known);
      overlap = found.overlap;
      details = [...citationDetails, ...found.details];
      if (overlap !== null && overlap < minOverlap) details.push({ reason: "low_overlap", text: found.unmatched.join(" ") });
    }
    const supported = details.length === 0;
    if (supported && claim) for (const citation of cited) usedBySupported.add(citation.id);
    results.push({ index, kind, text: segment.text, citationIds: ids, claim, supported, reasons: reasonsOf(details),
      details, overlap: round(overlap), layout: { block: segment.block, prefix: segment.prefix } });
  }
  const supportedClaims = results.filter((result) => result.claim && result.supported).length, unsupported = results.filter((result) => !result.supported).length;
  const text = supportedText(results);
  for (const result of results) delete result.layout;
  return {
    segments: results,
    supportedText: text,
    coverage: { status: supportedClaims === 0 ? "insufficient" : unsupported ? "partial" : "matched", segments: results.length,
      supported: results.length - unsupported, unsupported, claims: results.filter((result) => result.claim).length, supportedClaims,
      abstained: abstains(Array.isArray(answer) ? answer.length === 1 && answer[0]?.text : answer) },
    evidence: { citations: pack.citations.size, usable: pack.passages.length, invalid: pack.invalid },
    minOverlap,
  };
}

// The supported segments with their Markdown structure and without markers,
// keeping a heading only over a supported claim, a lead-in only before one,
// and connecting text only when something it connects survives.
function supportedText(results) {
  const anyClaim = results.some((result) => result.claim && result.supported);
  const kept = results.filter((result, at) => {
    if (!result.supported) return false;
    if (result.claim || result.kind === "closing") return true;
    if (result.kind === "heading") {
      for (const next of results.slice(at + 1)) { if (next.kind === "heading") return false; if (next.claim && next.supported) return true; }
      return false;
    }
    if (result.kind === "lead_in") return results.slice(at + 1).find((next) => next.claim)?.supported === true;
    return anyClaim;
  });
  let text = "", last = null;
  const prefixed = new Set();
  for (const result of kept) {
    const { block, prefix } = result.layout;
    const separator = !last ? "" : block === last.layout.block ? " " : last.kind === "item" && result.kind === "item" ? "\n" : "\n\n";
    text += separator + (prefixed.has(block) ? "" : prefix) + result.text;
    prefixed.add(block); last = result;
  }
  return text;
}
