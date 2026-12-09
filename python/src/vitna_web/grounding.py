"""Grounding check for an answer written from Vitna Search evidence.

A model writes the answer from the verbatim passages ``/v1/research`` returns
and cites them; this module decides, segment by segment, whether each one is
supported by the passages it cites. It reads tokens, not meaning: it confirms
that what a segment states (numbers, dates, quotations, names and enough of its
content words) occurs in the cited passages. It cannot tell a negated, reversed
or role-swapped claim from the original, because those reuse the same words.
``docs/search/grounding.md`` has the contract, the measured precision and
recall, and those limits.

Deterministic, standard library only, ported line for line from
``platform/search/grounding.mjs`` / ``sdk/js/grounding.mjs``.
"""

from __future__ import annotations

from decimal import Context, Decimal, ROUND_HALF_UP
import math
import re
import unicodedata
from typing import Any, Dict, List, Mapping, Optional, Sequence, Set, Tuple, Union

GROUNDING_MIN_OVERLAP = 0.45
GROUNDING_REASONS: Tuple[str, ...] = (
    "missing_citation",
    "unknown_citation",
    "invalid_citation",
    "unsupported_number",
    "unsupported_quote",
    "unsupported_name",
    "low_overlap",
)
INSUFFICIENT_EVIDENCE = "INSUFFICIENT_EVIDENCE"

_MAX_ANSWER_CHARACTERS = 200_000
_MAX_SEGMENTS = 2_000
_MAX_CITATIONS = 1_000
_MAX_PASSAGE_POINTS = 100_000
_MAX_STRUCTURAL_WORDS = 20


class GroundingError(ValueError):
    """Raised when evidence, answer, or options violate the grounding contract."""

    def __init__(self, code: str, message: Optional[str] = None) -> None:
        super().__init__(message or code)
        self.code = code
        self.message = message or code


def _fault(code: str, message: Optional[str] = None) -> GroundingError:
    return GroundingError(code, message)


def _is_record(value: Any) -> bool:
    return isinstance(value, Mapping)


def _as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _is_letter(ch: str) -> bool:
    return unicodedata.category(ch)[0] == "L"


def _is_ln(ch: str) -> bool:
    return unicodedata.category(ch)[0] in ("L", "N")


def _has_letter(text: str) -> bool:
    return any(_is_letter(ch) for ch in text)


def _has_ln(text: str) -> bool:
    return any(_is_ln(ch) for ch in text)


_STOPWORDS = frozenset("""a about above according across after afterwards again against ago all almost along already also although always am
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
don doesn didn isn aren wasn weren won wouldn couldn shouldn hasn haven hadn ll ve re""".split())

_UNITS: Dict[str, int] = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11,
    "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
}
_TENS: Dict[str, int] = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}
_SCALES: Dict[str, float] = {
    "hundred": 100, "thousand": 1e3, "million": 1e6, "billion": 1e9, "trillion": 1e12,
}
_MONTHS: Dict[str, int] = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
    "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}
_CALENDAR = frozenset([*_MONTHS.keys(), "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"])
_CONNECTORS = frozenset(["of", "the", "de", "la", "le", "du", "da", "di", "del", "della", "van", "von", "der", "den", "y", "al", "bin", "ibn"])
_ABBREVIATIONS = frozenset("al approx ca cf co corp dept dr eg esp est etc fig figs gen gov ie inc jr lt ltd mr mrs ms mt no nos pp prof rep sen sr st vol vols vs".split(" "))
_CURRENCIES: Dict[str, str] = {
    "$": "$", "us$": "$", "usd": "$", "dollar": "$", "dollars": "$",
    "c$": "C$", "a$": "A$", "\u20ac": "\u20ac", "eur": "\u20ac", "euro": "\u20ac", "euros": "\u20ac",
    "\u00a3": "\u00a3", "gbp": "\u00a3", "sterling": "\u00a3", "\u00a5": "\u00a5", "jpy": "\u00a5", "yen": "\u00a5",
    "\u20b9": "\u20b9", "inr": "\u20b9", "rupee": "\u20b9", "rupees": "\u20b9", "chf": "CHF",
}
_LETTERS: Dict[str, str] = {
    "\u0142": "l", "\u00f8": "o", "\u0111": "d", "\u0127": "h", "\u0131": "i",
    "\u00df": "ss", "\u00e6": "ae", "\u0153": "oe", "\u00fe": "th", "\u00f0": "d",
}
_LETTERS_RE = re.compile("[\u0142\u00f8\u0111\u0127\u0131\u00df\u00e6\u0153\u00fe\u00f0]")
_APOSTROPHE_RE = re.compile("[\u2018\u2019\u02bc]")
_POSSESSIVE_RE = re.compile(r"([^\W_])'s(?![^\W_])")
_WORDS_RE = re.compile(r"[^\W_]+")
_ASCII_DIGIT_RE = re.compile(r"[0-9]")


def fold(text: str) -> str:
    """NFKC, lower case, diacritics and letter variants folded, typographic apostrophes made plain."""
    decomposed = unicodedata.normalize("NFD", unicodedata.normalize("NFKC", text).lower())
    stripped = "".join(ch for ch in decomposed if not unicodedata.category(ch).startswith("M"))
    folded = _LETTERS_RE.sub(lambda match: _LETTERS[match.group(0)], stripped)
    return _APOSTROPHE_RE.sub("'", folded)


def words_of(text: str) -> List[str]:
    """Folded words in order, possessive 's dropped; the unit quotes and names are matched in."""
    return _WORDS_RE.findall(_POSSESSIVE_RE.sub(r"\1", fold(text)))


def _strip_acronym_plural(text: str) -> str:
    """Strip trailing lowercase plural 's' from uppercase acronyms before folding."""
    out: List[str] = []
    i = 0
    n = len(text)
    while i < n:
        if not _is_ln(text[i]):
            out.append(text[i])
            i += 1
            continue
        start = i
        while i < n and _is_ln(text[i]):
            i += 1
        token = text[start:i]
        if len(token) >= 3 and token[-1] == "s" and all(unicodedata.category(ch) == "Lu" for ch in token[:-1]):
            out.append(token[:-1])
        else:
            out.append(token)
    return "".join(out)


def _stems_of(text: str) -> List[str]:
    return [stem(word) for word in words_of(_strip_acronym_plural(text))]


def stem(word: str) -> str:
    """A light suffix stripper, the same on both sides, so 'spans' meets 'spanning'."""
    if len(word) <= 3 or _ASCII_DIGIT_RE.search(word):
        return word
    w = word
    if re.search(r"[^aeiou]ies$", w) or re.search(r"[^aeiou]ied$", w):
        w = f"{w[:-3]}y"
    elif w.endswith("sses"):
        w = w[:-2]
    elif w.endswith("s") and not re.search(r"(?:ss|us|is)$", w):
        w = w[:-1]
    if w.endswith("ing") and re.search(r"[aeiouy]", w[:-3]) and len(w) > 4:
        w = w[:-3]
    elif w.endswith("ed") and re.search(r"[aeiouy]", w[:-2]) and len(w) > 3:
        w = w[:-2]
    if re.search(r"([b-df-hj-np-tv-z])\1$", w) and not re.search(r"(?:ll|ss|zz)$", w):
        w = w[:-1]
    if w.endswith("ly") and len(w) > 5:
        w = w[:-2]
    if w.endswith("e") and len(w) > 2:
        w = w[:-1]
    return w


def _content_word(word: str) -> bool:
    return (
        len(word) > 1
        and _has_letter(word)
        and not _ASCII_DIGIT_RE.search(word)
        and word not in _STOPWORDS
        and word not in _UNITS
        and word not in _TENS
        and word not in _SCALES
        and word not in _CALENDAR
    )


def _contains_sequence(haystack: Sequence[str], needle: Sequence[str]) -> bool:
    if not needle or len(needle) > len(haystack):
        return False
    first = needle[0]
    limit = len(haystack) - len(needle)
    at = 0
    while at <= limit:
        try:
            at = haystack.index(first, at)
        except ValueError:
            return False
        if at > limit:
            return False
        if list(haystack[at : at + len(needle)]) == list(needle):
            return True
        at += 1
    return False


def _to_precision(value: Union[int, float], digits: int) -> Union[int, float]:
    dec = Context(prec=digits, rounding=ROUND_HALF_UP).create_decimal(str(float(value)))
    as_float = float(+Context(prec=digits, rounding=ROUND_HALF_UP).create_decimal(dec))
    if as_float.is_integer() and abs(as_float) < 1e16:
        return int(as_float)
    return as_float


def _canonical(value: Union[int, float]) -> Union[int, float]:
    return _to_precision(value, 12)


def _significant(digits: str) -> int:
    plain = re.sub(r"^0+", "", re.sub(r"[,. ]", "", digits))
    kept = plain if "." in digits else re.sub(r"0+$", "", plain)
    return max(1, len(kept))


_HEDGE_RE = re.compile(r"(?:\b(?:about|around|roughly|approximately|approx\.?|nearly|almost|some|circa|close to)\s+|~\s?)$", re.IGNORECASE)
_NUMERAL_RE = re.compile(r"[0-9]{1,3}(?:,[0-9]{3})+(?![0-9])(?:\.[0-9]+)?|[0-9]{1,3}(?: [0-9]{3}){2,}(?![0-9])(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?")
_CURRENCY_PREFIX_RE = re.compile("(US\\$|C\\$|A\\$|[$\\u20ac\\u00a3\\u00a5\\u20b9]|\\b(?:USD|EUR|GBP|JPY|INR|CHF)\\s?)$")
_PERCENT_TAIL_RE = re.compile(r"^\s?(?:%|percent\b|per\s?cent\b)", re.IGNORECASE)
_SCALE_TAIL_RE = re.compile(r"^\s?(thousand|million|billion|trillion)\b", re.IGNORECASE)
_SHORT_SCALE_TAIL_RE = re.compile(r"^\s?(k|m|mn|bn|b|tn)\b", re.IGNORECASE)
_CURRENCY_TAIL_RE = re.compile(r"^\s?(dollars?|euros?|sterling|yen|rupees?|usd|eur|gbp|jpy|inr|chf)\b", re.IGNORECASE)
_SHORT_SCALES: Dict[str, float] = {"k": 1e3, "m": 1e6, "mn": 1e6, "b": 1e9, "bn": 1e9, "tn": 1e12}


def _hedged(text: str, at: int) -> bool:
    return bool(_HEDGE_RE.search(text[max(0, at - 24) : at]))


def _numerals(text: str) -> List[Dict[str, Any]]:
    found: List[Dict[str, Any]] = []
    for match in _NUMERAL_RE.finditer(text):
        before = text[max(0, match.start() - 8) : match.start()]
        if (before and (_is_ln(before[-1]) or before[-1] == "_")) or re.search(r"[0-9][.,]$", before):
            continue
        prefix = _CURRENCY_PREFIX_RE.search(before)
        currency: Optional[str] = _CURRENCIES[prefix.group(1).strip().lower()] if prefix else None
        kind = "number"
        scale: float = 1
        consumed = 0
        after = text[match.end() : match.end() + 40]
        tail = _PERCENT_TAIL_RE.match(after)
        if tail:
            kind = "percent"
            consumed = len(tail.group(0))
        else:
            tail = _SCALE_TAIL_RE.match(after)
            if tail:
                scale = _SCALES[tail.group(1).lower()]
                consumed = len(tail.group(0))
            elif currency:
                short = _SHORT_SCALE_TAIL_RE.match(after)
                if short:
                    scale = _SHORT_SCALES[short.group(1).lower()]
                    consumed = len(short.group(0))
            word = _CURRENCY_TAIL_RE.match(after[consumed:])
            if word:
                if currency is None:
                    currency = _CURRENCIES[word.group(1).lower()]
                consumed += len(word.group(0))
            if currency:
                kind = "money"
        start = match.start() - (len(prefix.group(0)) if prefix else 0)
        end = match.end() + consumed
        found.append({
            "kind": kind,
            "currency": currency,
            "value": _canonical(float(match.group(0).replace(",", "").replace(" ", "")) * scale),
            "digits": _significant(match.group(0)),
            "hedged": _hedged(text, start),
            "text": text[start:end].strip(),
            "start": start,
            "end": end,
        })
    return found


_ALPHA_RE = re.compile(r"[A-Za-z]+")
_WORD_MONEY_TAIL_RE = re.compile(r"^\s?(dollars?|euros?|sterling|yen|rupees?)\b", re.IGNORECASE)


def _word_numbers(text: str) -> List[Dict[str, Any]]:
    toks = [{"word": m.group(0).lower(), "start": m.start(), "end": m.end()} for m in _ALPHA_RE.finditer(text)]

    def joined(left: int, right: int) -> bool:
        return bool(re.match(r"^(?:\s+|-)$", text[toks[left]["end"] : toks[right]["start"]]))

    def numeric(at: int) -> bool:
        if at < 0 or at >= len(toks):
            return False
        w = toks[at]["word"]
        return (
            w in _UNITS
            or w in _TENS
            or w in _SCALES
            or (w == "a" and at + 1 < len(toks) and toks[at + 1]["word"] in _SCALES and joined(at, at + 1))
        )

    found: List[Dict[str, Any]] = []
    at = 0
    while at < len(toks):
        if not numeric(at) or toks[at]["word"] in _SCALES:
            at += 1
            continue
        end = at
        while end + 1 < len(toks) and joined(end, end + 1) and (
            numeric(end + 1)
            or (
                toks[end + 1]["word"] == "and"
                and toks[end]["word"] in _SCALES
                and numeric(end + 2)
                and joined(end + 1, end + 2)
            )
        ):
            end += 1
        words = [toks[i]["word"] for i in range(at, end + 1)]
        next_word = toks[end + 1]["word"] if end + 1 < len(toks) else ""
        prev_word = toks[at - 1]["word"] if at > 0 else ""
        if len(words) == 1 and words[0] == "one" and (
            re.match(r"^(?:of|another|or|by|and)$", next_word)
            or re.match(r"^(?:no|any|every|each|this|that|which|the|some)$", prev_word)
        ):
            at = end + 1
            continue
        total: float = 0
        group: float = 0
        for word in words:
            if word == "a":
                group = 1
            elif word in _UNITS:
                group += _UNITS[word]
            elif word in _TENS:
                group += _TENS[word]
            elif word == "hundred":
                group = (group or 1) * 100
            elif word in _SCALES:
                total += (group or 1) * _SCALES[word]
                group = 0
        raw_val = total + group
        value: Union[int, float] = int(raw_val) if float(raw_val).is_integer() else raw_val
        after = text[toks[end]["end"] : toks[end]["end"] + 16]
        percent = _PERCENT_TAIL_RE.match(after)
        money = None if percent else _WORD_MONEY_TAIL_RE.match(after)
        found.append({
            "kind": "percent" if percent else "money" if money else "number",
            "currency": _CURRENCIES[money.group(1).lower()] if money else None,
            "value": value,
            "digits": _significant(str(value)),
            "hedged": _hedged(text, toks[at]["start"]),
            "text": text[toks[at]["start"] : toks[end]["end"]],
            "start": toks[at]["start"],
            "end": toks[end]["end"],
        })
        at = end + 1
    return found


_MONTH_PAT = r"(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b\.?"
_DAY_PAT = r"([0-9]{1,2})(?:st|nd|rd|th)?"
_DATE_PATTERNS = [
    (re.compile(r"\b([0-9]{4})-([0-9]{2})-([0-9]{2})\b"), lambda m: {"y": int(m.group(1)), "m": int(m.group(2)), "d": int(m.group(3))}),
    (re.compile(rf"\b{_DAY_PAT}\s+(?:of\s+)?{_MONTH_PAT},?\s+([0-9]{{4}})\b"), lambda m: {"y": int(m.group(3)), "m": _MONTHS.get(m.group(2).rstrip(".").lower(), 0), "d": int(m.group(1))}),
    (re.compile(rf"\b{_MONTH_PAT}\s+{_DAY_PAT},?\s+([0-9]{{4}})\b"), lambda m: {"y": int(m.group(3)), "m": _MONTHS.get(m.group(1).rstrip(".").lower(), 0), "d": int(m.group(2))}),
    (re.compile(rf"\b{_MONTH_PAT},?\s+([0-9]{{4}})\b"), lambda m: {"y": int(m.group(2)), "m": _MONTHS.get(m.group(1).rstrip(".").lower(), 0), "d": None}),
    (re.compile(rf"\b{_DAY_PAT}\s+(?:of\s+)?{_MONTH_PAT}"), lambda m: {"y": None, "m": _MONTHS.get(m.group(2).rstrip(".").lower(), 0), "d": int(m.group(1))}),
    (re.compile(rf"\b{_MONTH_PAT}\s+{_DAY_PAT}\b"), lambda m: {"y": None, "m": _MONTHS.get(m.group(1).rstrip(".").lower(), 0), "d": int(m.group(2))}),
]


def _dates(text: str) -> List[Dict[str, Any]]:
    found: List[Dict[str, Any]] = []
    for pattern, reader in _DATE_PATTERNS:
        for match in pattern.finditer(text):
            start, end = match.start(), match.end()
            date = reader(match)
            if (
                any(other["start"] < end and start < other["end"] for other in found)
                or not (1 <= date["m"] <= 12)
                or (date["d"] is not None and not (1 <= date["d"] <= 31))
                or (date["y"] is not None and not (1000 <= date["y"] <= 2999))
            ):
                continue
            found.append({**date, "text": match.group(0).strip(), "start": start, "end": end})
    return found


def numeric_facts(text: str, *, claim: bool = False) -> Dict[str, List[Dict[str, Any]]]:
    """Numbers, percentages, money amounts, years and dates in a text."""
    normal = unicodedata.normalize("NFKC", text)
    found = _dates(normal)
    masked = normal
    if claim:
        for date in found:
            masked = masked[: date["start"]] + (" " * (date["end"] - date["start"])) + masked[date["end"] :]
    numbers = sorted([*_numerals(masked), *_word_numbers(masked)], key=lambda item: item["start"])
    return {"dates": found, "numbers": numbers}


def _number_supported(fact: Mapping[str, Any], passages: Sequence[Mapping[str, Any]]) -> bool:
    for passage in passages:
        for other in passage["facts"]["numbers"]:
            if fact["kind"] == "percent" and other["kind"] != "percent":
                continue
            if fact["kind"] == "money" and (other["kind"] != "money" or other["currency"] != fact["currency"]):
                continue
            if other["value"] == fact["value"]:
                return True
            if fact["hedged"] and _canonical(_to_precision(other["value"], fact["digits"])) == fact["value"]:
                return True
    return False


def _date_supported(date: Mapping[str, Any], passages: Sequence[Mapping[str, Any]]) -> bool:
    for passage in passages:
        for other in passage["facts"]["dates"]:
            if other["m"] != date["m"]:
                continue
            if date["d"] is not None and other["d"] != date["d"]:
                continue
            if date["y"] is None or other["y"] == date["y"]:
                return True
            if other["y"] is None and any(num["value"] == date["y"] for num in passage["facts"]["numbers"]):
                return True
    return False


_DOUBLE_QUOTE_RE = re.compile(r'"([^"\n]{1,500})"')
_CURLY_DOUBLE_QUOTE_RE = re.compile("\u201c([^\u201d\n]{1,500})\u201d")
_GUILLEMET_RE = re.compile("\u00ab([^\u00bb\n]{1,500})\u00bb")
_CURLY_SINGLE_QUOTE_RE = re.compile("\u2018([^\u2018\u2019\n]{1,500}?)\u2019")
_PLAIN_SINGLE_QUOTE_RE = re.compile(r"(?:^|(?<![^\W_]))'([^'\n]{1,500}?)'(?![^\W_])")


def quoted_strings(text: str) -> List[str]:
    """The quoted strings in a text that hold at least one word."""
    found: List[str] = []
    for pattern in (_DOUBLE_QUOTE_RE, _CURLY_DOUBLE_QUOTE_RE, _GUILLEMET_RE):
        for match in pattern.finditer(text):
            if words_of(match.group(1)):
                found.append(match.group(1).strip())
    for match in _CURLY_SINGLE_QUOTE_RE.finditer(text):
        end = match.end()
        if end < len(text) and _is_letter(text[end]):
            continue
        if words_of(match.group(1)):
            found.append(match.group(1).strip())
    for match in _PLAIN_SINGLE_QUOTE_RE.finditer(text):
        if words_of(match.group(1)):
            found.append(match.group(1).strip())
    return found


_TOKEN_RE = re.compile("[^\\W_]+(?:['\\u2019.-][^\\W_]+)*")
_GAP_INITIAL_RE = re.compile("[.:;!?\"\\u201c\\u2018\\u2014\\u2013\\u2022]")


def _capitalised(token: str) -> bool:
    if not token:
        return False
    if unicodedata.category(token[0]) == "Lu":
        return True
    idx = 0
    while idx < len(token) and unicodedata.category(token[idx]) == "Ll":
        idx += 1
    return idx > 0 and idx < len(token) and unicodedata.category(token[idx]) == "Lu"


def _bare(token: str) -> str:
    folded = fold(token)
    return folded[:-2] if folded.endswith("'s") else folded


def _tokens(text: str) -> List[Dict[str, Any]]:
    found: List[Dict[str, Any]] = []
    for match in _TOKEN_RE.finditer(text):
        previous = found[-1] if found else None
        gap = text[previous["end"] : match.start()] if previous else ""
        found.append({
            "token": match.group(0),
            "start": match.start(),
            "end": match.end(),
            "gap": gap,
            "initial": previous is None or bool(_GAP_INITIAL_RE.search(gap)),
        })
    return found


def _proper_nouns(passages: Sequence[Mapping[str, Any]]) -> Set[str]:
    known: Set[str] = set()
    for passage in passages:
        for tok in _tokens(passage["text"]):
            if not tok["initial"] and _capitalised(tok["token"]):
                known.add(_bare(tok["token"]))
    return known


def capitalised_names(
    text: str,
    *,
    known: Optional[Set[str]] = None,
    support_words: Optional[Set[str]] = None,
) -> List[str]:
    """Capitalised names: runs of capitalised words with name connectors between them."""
    known_set = known if known is not None else set()
    support_set = support_words if support_words is not None else set()
    runs: List[str] = []
    run: List[Dict[str, Any]] = []

    def flush() -> None:
        nonlocal run
        while run and not _capitalised(run[-1]["token"]):
            run.pop()
        if run and run[0]["initial"]:
            head = _bare(run[0]["token"])
            if head in _STOPWORDS or (head not in known_set and (len(run) == 1 or head in support_set)):
                run.pop(0)
            while run and not _capitalised(run[0]["token"]):
                run.pop(0)
        if run:
            runs.append(" ".join(tok["token"] for tok in run))
        run = []

    for tok in _tokens(unicodedata.normalize("NFKC", text)):
        folded = _bare(tok["token"])
        joins = bool(run) and bool(re.match(r"^\s+$", tok["gap"])) and not tok["initial"]
        if _capitalised(tok["token"]) and _has_letter(tok["token"]) and folded != "i" and folded not in _CALENDAR:
            if not joins:
                flush()
            run.append(tok)
        elif joins and folded in _CONNECTORS:
            run.append(tok)
        else:
            flush()
    flush()
    return runs


_BRACKET_RE = re.compile(r"\[([^\[\]\n]{1,200})\](?!\()")
_MARKER_PART_RE = re.compile(r"^[A-Za-z]{0,16}[0-9]{1,6}(?:\s*[-\u2013]\s*[A-Za-z]{0,16}[0-9]{1,6})?$")
_NEXT_BRACKET_RE = re.compile(r"^\s*\[([^\[\]\n]{1,200})\](?!\()")
_SENTENCE_END_RE = re.compile("[.!?\\u2026]+[\"'\\u201d\\u2019)]*")


def _marker_ids(inner: str, known_ids: Set[str]) -> Optional[List[str]]:
    parts = [part.strip() for part in re.split(r"\s*[,;]\s*", inner)]
    if all(part in known_ids or bool(_MARKER_PART_RE.match(part)) for part in parts):
        return parts
    return None


def _citations_in(raw: str, known_ids: Set[str]) -> List[str]:
    ids: List[str] = []
    for match in _BRACKET_RE.finditer(raw):
        for cid in _marker_ids(match.group(1), known_ids) or []:
            if cid not in ids:
                ids.append(cid)
    return ids


def _clean(raw: str, known_ids: Set[str]) -> str:
    without_markers = _BRACKET_RE.sub(
        lambda m: "" if _marker_ids(m.group(1), known_ids) is not None else m.group(0),
        raw,
    )
    unlinked = re.sub(r"\[([^\[\]\n]+)\]\([^)\s]+\)", r"\1", without_markers)
    unformatted = re.sub(r"\*\*|__|`", "", unlinked)
    spaced = re.sub(r"\s+([.,;:!?])", r"\1", unformatted)
    return re.sub(r"\s{2,}", " ", spaced).strip()


def _starts_sentence(ch: str) -> bool:
    cat = unicodedata.category(ch)
    return cat == "Lu" or cat[0] == "N" or ch in "\"'\u201c\u2018(["


def _trailing_word(segment_slice: str) -> Optional[str]:
    idx = len(segment_slice) - 1
    while idx >= 0 and (_is_letter(segment_slice[idx]) or segment_slice[idx] == "."):
        idx -= 1
    candidate = segment_slice[idx + 1 :]
    if not candidate or not _is_letter(candidate[0]):
        return None
    if idx >= 0 and not (segment_slice[idx].isspace() or segment_slice[idx] == "("):
        return None
    return candidate


def _is_initialism(word: str) -> bool:
    parts = word.split(".")
    return len(parts) >= 2 and all(len(part) == 1 and _is_letter(part) for part in parts)


def _split_sentences(text: str, known_ids: Set[str]) -> List[str]:
    sentences: List[str] = []
    start = 0
    for match in _SENTENCE_END_RE.finditer(text):
        end = match.end()
        markers = 0
        while True:
            nxt = _NEXT_BRACKET_RE.match(text[end:])
            if not nxt or _marker_ids(nxt.group(1), known_ids) is None:
                break
            end += len(nxt.group(0))
            markers += 1
        rest = text[end:]
        following = rest.lstrip()
        if rest and not rest[0].isspace():
            continue
        if following and not markers:
            if not _starts_sentence(following[0]):
                continue
            word = _trailing_word(text[start : match.start()])
            if match.group(0)[0] == "." and word and (
                word.lower().replace(".", "") in _ABBREVIATIONS
                or (len(word) == 1 and _is_letter(word))
                or _is_initialism(word)
            ):
                continue
        piece = text[start:end].strip()
        if piece:
            sentences.append(piece)
        start = end
    tail = text[start:].strip()
    if tail:
        sentences.append(tail)
    return sentences


_LIST_ITEM_RE = re.compile(r"^([-*+\u2022]|[0-9]{1,3}[.)])\s+(.*)$")
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*$")
_BOLD_HEADING_RE = re.compile(r"^(\*\*|__)([^*_]+?)\1:?$")
_ABSTAINS_RE = re.compile("^[\t\n\r *_`\"'\\u201c\\u201d]*INSUFFICIENT_EVIDENCE[\t\n\r *_`\"'\\u201c\\u201d.]*$")


def _abstains(text: Any) -> bool:
    return isinstance(text, str) and bool(_ABSTAINS_RE.match(text))


def _parse(text: Any, known_ids: Set[str]) -> List[Dict[str, Any]]:
    if not isinstance(text, str):
        raise _fault("grounding_invalid_answer", "the answer must be text or a segment list")
    if len(text) > _MAX_ANSWER_CHARACTERS:
        raise _fault("grounding_invalid_answer", f"answers are limited to {_MAX_ANSWER_CHARACTERS} characters")
    if _abstains(text):
        return []
    blocks: List[Dict[str, Any]] = []
    current: Optional[Dict[str, Any]] = None
    fenced = False
    for line in re.sub(r"\r\n?", "\n", text).split("\n"):
        trimmed = line.strip()
        if trimmed.startswith("```"):
            fenced = not fenced
            current = None
            continue
        if not trimmed or (not fenced and re.match(r"^(?:[-*_]\s*){3,}$", trimmed)):
            current = None
            continue
        if not fenced:
            h_match = _HEADING_RE.match(trimmed)
            b_match = None if h_match else _BOLD_HEADING_RE.match(trimmed)
            if h_match or (b_match and not re.search(r"[.!?]$", b_match.group(2))):
                if h_match:
                    blocks.append({"kind": "heading", "prefix": f"{h_match.group(1)} ", "text": h_match.group(2)})
                else:
                    blocks.append({"kind": "heading", "prefix": "", "text": trimmed})
                current = None
                continue
            item_match = _LIST_ITEM_RE.match(trimmed)
            if item_match:
                current = {"kind": "item", "prefix": f"{item_match.group(1)} ", "text": item_match.group(2)}
                blocks.append(current)
                continue
        if current is not None:
            current["text"] += f" {trimmed}"
        else:
            current = {"kind": "paragraph", "prefix": "", "text": trimmed}
            blocks.append(current)

    segments: List[Dict[str, Any]] = []
    for block_idx, block in enumerate(blocks):
        kind = block["kind"]
        prefix = block["prefix"]
        body = block["text"]
        raws = [body] if kind == "heading" else _split_sentences(body, known_ids)
        for raw in raws:
            ids = _citations_in(raw, known_ids)
            cleaned = _clean(raw, known_ids)
            if not _has_ln(cleaned) and segments:
                last = segments[-1]
                for cid in ids:
                    if cid not in last["citationIds"]:
                        last["citationIds"].append(cid)
                continue
            if not _has_ln(cleaned):
                continue
            segments.append({
                "text": cleaned,
                "citationIds": ids,
                "kind": "heading" if kind == "heading" else "item" if kind == "item" else "sentence",
                "block": block_idx,
                "prefix": prefix,
            })
            if len(segments) > _MAX_SEGMENTS:
                raise _fault("grounding_invalid_answer", f"answers are limited to {_MAX_SEGMENTS} segments")
    return segments


def parse_cited_answer(text: str, *, known_ids: Optional[Set[str]] = None) -> List[Dict[str, Any]]:
    """Markdown answer text with inline [c1] markers parsed into segments."""
    return [
        {"text": seg["text"], "citationIds": seg["citationIds"], "kind": seg["kind"]}
        for seg in _parse(text, set(known_ids) if known_ids is not None else set())
    ]


def _read_segments(answer: Any, known_ids: Set[str]) -> List[Dict[str, Any]]:
    if isinstance(answer, str):
        return _parse(answer, known_ids)
    if not isinstance(answer, list) or len(answer) > _MAX_SEGMENTS:
        raise _fault("grounding_invalid_answer", "the answer must be text or a segment list")
    if len(answer) == 1 and _is_record(answer[0]) and _abstains(answer[0].get("text")):
        return []
    block = -1
    previous: Optional[str] = None
    parsed: List[Dict[str, Any]] = []
    for segment in answer:
        if (
            not _is_record(segment)
            or not isinstance(segment.get("text"), str)
            or len(segment["text"]) > _MAX_ANSWER_CHARACTERS
            or (
                "citationIds" in segment
                and segment["citationIds"] is not None
                and (not isinstance(segment["citationIds"], list) or any(not isinstance(cid, str) for cid in segment["citationIds"]))
            )
        ):
            raise _fault("grounding_invalid_answer", "each segment needs text and, optionally, a list of citation ids")
        trimmed = segment["text"].strip()
        heading = _HEADING_RE.match(trimmed)
        item = None if heading else _LIST_ITEM_RE.match(trimmed)
        kind = "heading" if (segment.get("kind") == "heading" or heading) else "item" if item else "sentence"
        if kind != "sentence" or previous != "sentence":
            block += 1
        previous = kind
        body = heading.group(2) if heading else item.group(2) if item else trimmed
        ids: List[str] = []
        for cid in [*(segment.get("citationIds") or []), *_citations_in(body, known_ids)]:
            if cid not in ids:
                ids.append(cid)
        prefix = f"{heading.group(1)} " if heading else f"{item.group(1)} " if item else ""
        parsed.append({"text": _clean(body, known_ids), "citationIds": ids, "kind": kind, "block": block, "prefix": prefix})
    return parsed


def _is_safe_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and -(2**53 - 1) <= value <= (2**53 - 1)


def read_evidence(evidence: Any) -> Dict[str, Any]:
    """The passages of a ``/v1/research`` response indexed by citation id."""
    if not _is_record(evidence) or not isinstance(evidence.get("citations"), list) or not isinstance(evidence.get("sources"), list):
        raise _fault("grounding_invalid_evidence", "evidence must be a /v1/research response with sources and citations")
    if len(evidence["citations"]) > _MAX_CITATIONS:
        raise _fault("grounding_invalid_evidence", f"evidence is limited to {_MAX_CITATIONS} citations")
    sources: Dict[str, Mapping[str, Any]] = {
        source["id"]: source
        for source in evidence["sources"]
        if _is_record(source) and isinstance(source.get("id"), str)
    }
    quoted: Dict[str, List[str]] = {}

    def add_quote(entry: Any) -> None:
        if not _is_record(entry) or not isinstance(entry.get("text"), str):
            return
        for cid in _as_list(entry.get("citationIds")):
            if isinstance(cid, str):
                bucket = quoted.setdefault(cid, [])
                if entry["text"] not in bucket:
                    bucket.append(entry["text"])

    for item in _as_list(evidence.get("overview")):
        add_quote(item)
    for section in _as_list(evidence.get("sections")):
        if _is_record(section):
            for item in _as_list(section.get("passages")):
                add_quote(item)
    for item in _as_list(evidence.get("passages")):
        add_quote(item)

    counts: Dict[str, int] = {}
    for citation in evidence["citations"]:
        if _is_record(citation) and isinstance(citation.get("id"), str):
            counts[citation["id"]] = counts.get(citation["id"], 0) + 1

    citations: Dict[str, Dict[str, Any]] = {}
    for citation in evidence["citations"]:
        if not _is_record(citation) or not isinstance(citation.get("id"), str) or not citation["id"]:
            raise _fault("grounding_invalid_evidence", "every citation needs a string id")
        cid = citation["id"]
        texts = list(quoted.get(cid, []))
        if isinstance(citation.get("text"), str) and citation["text"] not in texts:
            texts.append(citation["text"])
        text = texts[0] if texts else ""
        start = citation.get("start")
        end = citation.get("end")
        source_id = citation.get("sourceId")
        source = sources.get(source_id) if isinstance(source_id, str) else None
        reason: Optional[str]
        if counts.get(cid, 0) > 1:
            reason = "duplicate_id"
        elif citation.get("offsetUnit") != "unicode_code_points":
            reason = "offset_unit"
        elif not _is_safe_int(start) or not _is_safe_int(end) or start < 0 or end <= start:
            reason = "offsets"
        elif source is None:
            reason = "unknown_source"
        elif not texts:
            reason = "missing_text"
        elif len(texts) > 1:
            reason = "conflicting_text"
        elif end - start > _MAX_PASSAGE_POINTS:
            reason = "too_long"
        elif len(text) != end - start:
            reason = "length_mismatch"
        elif isinstance(source.get("text"), str) and source["text"][start:end] != text:
            reason = "source_text_mismatch"
        else:
            reason = None
        citations[cid] = (
            {"id": cid, "reason": reason}
            if reason is not None
            else {"id": cid, "sourceId": source_id, "start": start, "end": end, "text": text}
        )

    passages = [cit for cit in citations.values() if "reason" not in cit]
    for passage in passages:
        passage["words"] = words_of(passage["text"])
        passage["stems"] = _stems_of(passage["text"])
        passage["stemSet"] = set(passage["stems"])
        passage["facts"] = numeric_facts(passage["text"])
    return {
        "citations": citations,
        "passages": passages,
        "known": _proper_nouns(passages),
        "invalid": [{"id": cit["id"], "reason": cit["reason"]} for cit in citations.values() if "reason" in cit],
    }


def _content_stems(text: str) -> Dict[str, str]:
    stems: Dict[str, str] = {}
    for word in words_of(_strip_acronym_plural(text)):
        if _content_word(word):
            stemmed = stem(word)
            if stemmed not in stems:
                stems[stemmed] = word
    return stems


def _inspect(segment: Mapping[str, Any], support: Sequence[Mapping[str, Any]], known: Set[str]) -> Dict[str, Any]:
    details: List[Dict[str, str]] = []
    heading = segment["kind"] == "heading"
    facts = numeric_facts(segment["text"], claim=True)
    for date in facts["dates"]:
        if not _date_supported(date, support):
            details.append({"reason": "unsupported_number", "text": date["text"]})
    for number in facts["numbers"]:
        if not _number_supported(number, support):
            details.append({"reason": "unsupported_number", "text": number["text"]})
    quotes = quoted_strings(segment["text"])
    for quoted in quotes:
        needle = words_of(quoted)
        if not any(_contains_sequence(passage["words"], needle) for passage in support):
            details.append({"reason": "unsupported_quote", "text": quoted})
    support_words: Set[str] = {word for passage in support for word in passage["words"]}
    names = [] if heading else capitalised_names(segment["text"], known=known, support_words=support_words)
    for name in names:
        needle = _stems_of(name)
        if not any(_contains_sequence(passage["stems"], needle) for passage in support):
            details.append({"reason": "unsupported_name", "text": name})
    stems = _content_stems(segment["text"])
    unmatched = [(s, w) for s, w in stems.items() if not any(s in passage["stemSet"] for passage in support)]
    return {
        "details": details,
        "specific": len(facts["dates"]) + len(facts["numbers"]) > 0 or len(quotes) > 0,
        "overlap": ((len(stems) - len(unmatched)) / len(stems)) if stems else None,
        "unmatched": [w for _, w in unmatched],
    }


def _reasons_of(details: Sequence[Mapping[str, str]]) -> List[str]:
    present = {detail["reason"] for detail in details}
    return [reason for reason in GROUNDING_REASONS if reason in present]


def _round_overlap(value: Optional[float]) -> Optional[Union[int, float]]:
    if value is None:
        return None
    rounded = math.floor(value * 10_000 + 0.5) / 10_000
    return int(rounded) if rounded.is_integer() else rounded


def _supported_text(results: Sequence[Mapping[str, Any]]) -> str:
    any_claim = any(result["claim"] and result["supported"] for result in results)
    kept: List[Mapping[str, Any]] = []
    for at, result in enumerate(results):
        if not result["supported"]:
            continue
        if result["claim"] or result["kind"] == "closing":
            kept.append(result)
        elif result["kind"] == "heading":
            survives = False
            for nxt in results[at + 1 :]:
                if nxt["kind"] == "heading":
                    break
                if nxt["claim"] and nxt["supported"]:
                    survives = True
                    break
            if survives:
                kept.append(result)
        elif result["kind"] == "lead_in":
            nxt_claim = next((nxt for nxt in results[at + 1 :] if nxt["claim"]), None)
            if nxt_claim is not None and nxt_claim["supported"] is True:
                kept.append(result)
        elif any_claim:
            kept.append(result)

    text = ""
    last: Optional[Mapping[str, Any]] = None
    prefixed: Set[int] = set()
    for result in kept:
        block = result["_layout"]["block"]
        prefix = result["_layout"]["prefix"]
        if last is None:
            separator = ""
        elif block == last["_layout"]["block"]:
            separator = " "
        elif last["kind"] == "item" and result["kind"] == "item":
            separator = "\n"
        else:
            separator = "\n\n"
        text += separator + ("" if block in prefixed else prefix) + result["text"]
        prefixed.add(block)
        last = result
    return text


def verify_answer(
    evidence: Any,
    answer: Any,
    *,
    min_overlap: float = GROUNDING_MIN_OVERLAP,
) -> Dict[str, Any]:
    """Check whether each segment of ``answer`` is supported by the evidence it cites."""
    if isinstance(min_overlap, bool) or not isinstance(min_overlap, (int, float)) or math.isnan(min_overlap) or not (0 <= min_overlap <= 1):
        raise _fault("grounding_invalid_options", "min_overlap must be a number from 0 to 1")
    pack = read_evidence(evidence)
    segments = _read_segments(answer, set(pack["citations"].keys()))
    results: List[Dict[str, Any]] = []
    used_by_supported: Set[str] = set()

    for index, segment in enumerate(segments):
        ids: List[str] = segment["citationIds"]
        words = len(words_of(segment["text"]))
        cited = [pack["citations"][cid] for cid in ids if cid in pack["citations"] and "reason" not in pack["citations"][cid]]
        citation_details = [
            *[{"reason": "unknown_citation", "text": cid} for cid in ids if cid not in pack["citations"]],
            *[{"reason": "invalid_citation", "text": cid} for cid in ids if cid in pack["citations"] and "reason" in pack["citations"][cid]],
        ]
        kind = segment["kind"]
        claim = True
        overlap: Optional[float] = None
        if (
            (kind == "heading" and words <= _MAX_STRUCTURAL_WORDS)
            or (
                not ids
                and words <= _MAX_STRUCTURAL_WORDS
                and (
                    segment["text"].endswith(":")
                    or (not _content_stems(segment["text"]) and not _inspect(segment, pack["passages"], pack["known"])["specific"])
                )
            )
        ):
            support = cited if cited else pack["passages"]
            found = _inspect(segment, support, pack["known"])
            if kind != "heading":
                kind = "lead_in" if segment["text"].endswith(":") else "connective"
            claim = False
            details = [*citation_details, *found["details"]]
        elif not ids:
            earlier = [pack["citations"][cid] for cid in used_by_supported]
            found = _inspect(segment, earlier, pack["known"]) if (index == len(segments) - 1 and words <= _MAX_STRUCTURAL_WORDS and earlier) else None
            if found is not None and not found["details"] and (found["overlap"] if found["overlap"] is not None else 1) >= min_overlap:
                kind = "closing"
                claim = False
                details = []
                overlap = found["overlap"]
            else:
                details = [{"reason": "missing_citation", "text": ""}]
        elif not cited:
            details = citation_details
        else:
            found = _inspect(segment, cited, pack["known"])
            overlap = found["overlap"]
            details = [*citation_details, *found["details"]]
            if overlap is not None and overlap < min_overlap:
                details.append({"reason": "low_overlap", "text": " ".join(found["unmatched"])})

        supported = len(details) == 0
        if supported and claim:
            for citation in cited:
                used_by_supported.add(citation["id"])
        results.append({
            "index": index,
            "kind": kind,
            "text": segment["text"],
            "citationIds": ids,
            "claim": claim,
            "supported": supported,
            "reasons": _reasons_of(details),
            "details": details,
            "overlap": _round_overlap(overlap),
            "_layout": {"block": segment["block"], "prefix": segment["prefix"]},
        })

    supported_claims = sum(1 for res in results if res["claim"] and res["supported"])
    unsupported = sum(1 for res in results if not res["supported"])
    text = _supported_text(results)
    for res in results:
        del res["_layout"]

    abstained_input = answer[0].get("text") if (isinstance(answer, list) and len(answer) == 1 and _is_record(answer[0])) else answer
    return {
        "segments": results,
        "supportedText": text,
        "coverage": {
            "status": "insufficient" if supported_claims == 0 else "partial" if unsupported else "matched",
            "segments": len(results),
            "supported": len(results) - unsupported,
            "unsupported": unsupported,
            "claims": sum(1 for res in results if res["claim"]),
            "supportedClaims": supported_claims,
            "abstained": _abstains(abstained_input),
        },
        "evidence": {
            "citations": len(pack["citations"]),
            "usable": len(pack["passages"]),
            "invalid": pack["invalid"],
        },
        "minOverlap": min_overlap,
    }
