// Speculative documentation and knowledge router: entry selection, source
// routing, and tier selection on debounced keystrokes, in process and at zero
// cost per pause.
//
// Sanity's "0.5-second agent" (sanity.io/engineering/the-0-5-second-agent)
// showed two structural wins over a traditional agent loop:
//
//   1. Replace the 1,328 ms Haiku tool call with a compact pre-compiled index
//      and a probability distribution over entry IDs plus `none_of_these`,
//      fetching two entries when probability mass splits (e.g. 0.74 and 0.19)
//      and skipping retrieval when `none_of_these` wins.
//   2. Speculate on debounced keystrokes (250 ms) so entry selection, source
//      choice, model routing, and document prefetch finish before the reader
//      presses Enter.
//
// Sanity pays 282 to 340 ms of network latency and $0.00008 per typing pause
// to TypeSafe's Jev API, and streams every unsubmitted keystroke prefix to a
// third party. Here the corpus index is already in memory and the scorer and
// policy engine are pure functions, so all three decisions (entry, source,
// model tier) run in process in under a millisecond, cost $0.00000 across any
// number of typing pauses, and send zero unsubmitted characters over the
// network.

/**
 * Published reference figures from Sanity's "The 0.5-second agent" benchmark,
 * held constant so the side-by-side receipt compares against the article's
 * own numbers.
 */
export const SANITY_BENCHMARK = Object.freeze({
  haikuToolCallMs: 1328,
  jevSingleChoiceMs: 282,
  jevBundled3QuestionMs: 340,
  kbFetchMs: 500,
  cerebrasTtftMs: 350,
  speculationCostUsd: 0.00008,
  debounceMs: 250,
});

/**
 * The longest question any decision here reads, in characters. Every entry
 * point (`questionTerms`, `speculateDocs`, `SpeculationCache`) cuts its input
 * to this before scoring, and `POST /docs/agent.json` refuses a longer one
 * outright, because that route is public and runs on the site's only thread.
 * A real documentation question is under 200 characters; 20,000 characters of
 * plain words took 224 ms to score on 2026-10-23, and a long hyphenated token
 * threw while compiling its pattern.
 */
export const MAX_QUESTION_CHARS = 500;

/**
 * Conversational question words that appear in natural-language prompts
 * ("How do I verify a signed Merkle root?") but do not identify a corpus
 * entry. Filtering these lets natural sentences resolve against the same
 * exact-substring index that keyword search uses.
 */
export const QUESTION_STOP_WORDS = new Set([
  "a",
  "about",
  "across",
  "all",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "available",
  "be",
  "been",
  "being",
  "between",
  "both",
  "but",
  "by",
  "calculated",
  "called",
  "can",
  "compare",
  "compared",
  "comparing",
  "comparison",
  "configured",
  "could",
  "defined",
  "describe",
  "did",
  "difference",
  "do",
  "does",
  "doing",
  "done",
  "each",
  "explain",
  "for",
  "from",
  "get",
  "give",
  "had",
  "has",
  "have",
  "having",
  "help",
  "here",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "know",
  "like",
  "make",
  "may",
  "me",
  "mean",
  "means",
  "measured",
  "might",
  "more",
  "most",
  "much",
  "must",
  "my",
  "need",
  "no",
  "not",
  "now",
  "of",
  "on",
  "one",
  "only",
  "or",
  "other",
  "our",
  "out",
  "over",
  "please",
  "relate",
  "related",
  "return",
  "returned",
  "returns",
  "should",
  "show",
  "so",
  "some",
  "such",
  "support",
  "supported",
  "take",
  "takes",
  "tell",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "together",
  "too",
  "under",
  "up",
  "us",
  "use",
  "used",
  "using",
  "versus",
  "very",
  "vs",
  "want",
  "was",
  "way",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "why",
  "will",
  "with",
  "work",
  "works",
  "would",
  "you",
  "your",
]);

const WEIGHT = { title: 7, heading: 5, summary: 3, text: 1.5, href: 4 };
const PAGE_BONUS = 3;

/**
 * Curated domain synonym map so natural-language paraphrases ("failover",
 * "pii", "tamper", "rss", "oauth", "compromise") resolve to the exact
 * corpus vocabulary without requiring an external embedding or Jev API call.
 *
 * @type {Record<string, string[]>}
 */
export const SYNONYM_EXPANSIONS = Object.freeze({
  "401": ["keys", "access", "connected-accounts", "redaction"],
  "403": ["unblocker", "access", "keys"],
  "404": ["fallbacks", "serving", "routes"],
  "429": ["fallbacks", "rate", "limits", "retry"],
  "500": ["fallbacks", "health", "rolling-back"],
  "502": ["fallbacks", "health", "relay", "serving"],
  "503": ["fallbacks", "health", "unblocker", "serving"],
  "504": ["fallbacks", "health", "unblocker"],
  audit: ["decision-pack", "attestation", "verifying"],
  average: ["reference", "median"],
  backup: ["backups", "fortnight"],
  benchmark: ["reference", "rate"],
  bill: ["bill", "quote-check", "counterfactual"],
  billing: ["bill", "checkout", "quote-check"],
  blocked: ["unblocker", "fallbacks", "serp"],
  bot: ["unblocker", "serp"],
  bundle: ["decision-pack", "artifact"],
  captcha: ["unblocker"],
  changelog: ["events", "feed", "market-event"],
  cloudflare: ["unblocker", "serp"],
  compromise: ["key-rotation", "keys"],
  cors: ["relay", "serving", "access"],
  cost: ["price", "rates", "bill"],
  credential: ["redaction", "keys"],
  cryptographic: ["ed25519", "merkle", "attestation", "sha256"],
  dispersion: ["spreads", "spread"],
  docker: ["serving", "backups", "health"],
  dotenv: ["keys", "config", "connected-accounts"],
  downtime: ["fallbacks", "health"],
  env: ["keys", "config", "connected-accounts"],
  failover: ["fallbacks", "fallback"],
  forbidden: ["unblocker", "access", "keys"],
  gap: ["spreads", "spread"],
  gateway: ["adapters", "relay", "serving"],
  google: ["serp", "search"],
  hallucinate: ["attestation", "verifying", "decision-pack"],
  hallucination: ["attestation", "verifying", "decision-pack"],
  hash: ["merkle", "sha256", "attestation"],
  headless: ["unblocker"],
  invoice: ["quote-check", "bill"],
  latency: ["speculate", "switchyard", "cache", "fallbacks"],
  login: ["connected-accounts", "access"],
  markup: ["spreads", "quote-check"],
  mask: ["redaction"],
  median: ["reference", "reference-rate"],
  ndjson: ["streaming", "events", "tape"],
  oauth: ["connected-accounts", "pkce"],
  outage: ["fallbacks", "health"],
  pii: ["redaction"],
  proxy: ["unblocker", "relay"],
  quota: ["bill", "usage", "counterfactual"],
   quote: ["quote-check", "spreads"],
  ratelimit: ["fallbacks", "rate", "limits"],
  restore: ["backups", "rolling-back"],
  revoke: ["keys", "access", "key-rotation"],
  rollback: ["rolling-back"],
  rotate: ["key-rotation", "sellers"],
  rss: ["feed", "org-feed"],
  scrape: ["unblocker", "web"],
  scrub: ["redaction"],
  secret: ["redaction", "keys"],
  signature: ["ed25519", "attestation", "signing", "verifying"],
  spend: ["bill", "counterfactual", "usage"],
  sse: ["streaming", "events", "relay", "serving"],
  subscribe: ["feed", "org-feed"],
  tamper: ["attestation", "merkle", "ed25519"],
  throttle: ["fallbacks", "rate", "limits"],
  throttled: ["fallbacks", "rate", "limits"],
  timeout: ["fallbacks", "health", "unblocker"],
  ttft: ["speculate", "switchyard", "cache"],
  unauthorized: ["keys", "access", "connected-accounts"],
  variance: ["spreads", "spread"],
  vendor: ["quote-check", "sellers", "provider-term"],
  webhook: ["events", "feed", "signing", "ed25519"],
});

/**
 * The curated synonyms for one word, or null. The table is a plain object, so
 * a bare `SYNONYM_EXPANSIONS[word]` hands back Object.prototype's own members
 * for the words "constructor" and "__proto__", and iterating that function
 * threw: any question naming a constructor crashed the drawer and answered 500
 * on `POST /docs/agent.json`. Only the table's own keys are synonyms.
 *
 * @param {string} word
 * @returns {readonly string[] | null}
 */
function synonymsOf(word) {
  return Object.hasOwn(SYNONYM_EXPANSIONS, word) ? SYNONYM_EXPANSIONS[word] : null;
}

/**
 * Trim a question and cut it to `MAX_QUESTION_CHARS`.
 *
 * @param {unknown} question
 * @returns {string}
 */
function boundedQuestion(question) {
  return String(question ?? "").trim().slice(0, MAX_QUESTION_CHARS).trim();
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const round2 = (n) => Math.round(n * 100) / 100;

function nowMs() {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

/**
 * Normalize a single token while preserving paths (`/api/v1/tape`), flags
 * (`--config`), and identifiers (`input_per_mtok`, `ed25519`).
 *
 * @param {string} raw
 * @returns {string}
 */
function cleanToken(raw) {
  return raw
    .toLowerCase()
    .replace(/^[("'[{<`]+/, "")
    .replace(/[?"'.,!;:`)\]}>]+$/, "")
    .trim();
}

/**
 * Light plural/gerund stemmer so "spreads" matches "spread" and "verifying"
 * matches "verify" without turning identifiers into fuzzy soup.
 *
 * @param {string} term
 * @returns {string[]}
 */
function variantsOf(term) {
  const out = [term];
  if (term.includes("/")) {
    for (const seg of term.split("/")) {
      const cleanSeg = seg.replace(/^[<{]+|[>}]+$/g, "");
      if (cleanSeg.length >= 3 && cleanSeg !== "api" && cleanSeg !== "docs" && cleanSeg !== "class") {
        out.push(cleanSeg);
      }
    }
    return [...new Set(out)];
  }
  if (term.includes("_") || term.length < 4) return out;
  if (term.endsWith("y") && term.length > 4) {
    out.push(`${term.slice(0, -1)}ies`, `${term.slice(0, -1)}ied`, `${term}ing`);
  }
  if (term.endsWith("ies") && term.length > 5) {
    out.push(`${term.slice(0, -3)}y`);
  } else if (term.endsWith("es") && term.length > 4) {
    out.push(term.slice(0, -2));
    out.push(term.slice(0, -1));
  } else if (term.endsWith("s") && !term.endsWith("ss") && term.length > 3) {
    out.push(term.slice(0, -1));
  }
  if (term.endsWith("ing") && term.length > 5) {
    const stem = term.slice(0, -3);
    out.push(stem, `${stem}e`);
  }
  if (term.endsWith("ed") && term.length > 4) {
    const stem = term.slice(0, -2);
    out.push(stem, `${stem}e`);
  }
  return [...new Set(out)];
}

const REGEX_CACHE = new Map();
const INDEX_STATS_CACHE = new WeakMap();

// A hyphen in a candidate matches any run of spaces, hyphens or slashes, so
// "rate-limit" finds "rate limit" and "rate/limit". A run of k hyphens is ONE
// quantified class, `[\s\-/]{k,}`, which matches exactly what the k chained
// `[\s\-/]+` groups it replaces matched. The chained form backtracked
// exponentially against a long run of spaces: a single token of 28 hyphens
// took 1.2 s on the corpus on 2026-10-23, each further hyphen roughly doubled
// it, and the route that runs it is public and single-threaded.
function escapeCandidatePattern(candidate) {
  return candidate
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/-+/g, (run) => (run.length === 1 ? "[\\s\\-/]+" : `[\\s\\-/]{${run.length},}`));
}

const SIMPLE_WORD_RE = /^[a-z0-9_]+$/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const WORD_SPLIT_RE = /[a-z0-9_]+/g;
const SUFFIXES = ["", "s", "es", "ed", "ing", "d"];

function matchesField(haystack, candidate, tokenSet = null, forms = null) {
  if (!haystack || !candidate) return false;
  if (forms && tokenSet) {
    for (let i = 0; i < forms.length; i += 1) {
      if (tokenSet.has(forms[i])) return true;
    }
    return false;
  }
  if (candidate.includes("/")) return haystack.includes(candidate);
  if (!candidate.includes("-") && !haystack.includes(candidate)) return false;
  let re = REGEX_CACHE.get(candidate);
  if (!re) {
    re = new RegExp(`(?:^|[^a-z0-9_])${escapeCandidatePattern(candidate)}(?:s|es|ed|ing|d)?(?:$|[^a-z0-9_])`);
    REGEX_CACHE.set(candidate, re);
  }
  return re.test(haystack);
}

/**
 * Precompute document-frequency statistics, structural title/heading words,
 * and lowercased entry token sets once per index reference (cached via WeakMap
 * so repeated keystroke pauses pay 0ms).
 *
 * @param {Array<{ href: string, title: string, heading: string | null, label: string, summary: string, text: string }>} index
 */
function getIndexStats(index) {
  let stats = INDEX_STATS_CACHE.get(index);
  if (stats) return stats;

  const docFreq = new Map();
  const allTokens = new Set();
  const headerWords = new Set();
  const tokenPostings = new Map();
  const pageEntryByHref = new Map();
  const totalEntries = index.length || 1;
  const lowerEntries = new Array(index.length);

  for (let i = 0; i < index.length; i += 1) {
    const entry = index[i];
    const title = (entry.title ?? "").toLowerCase();
    const heading = (entry.heading ?? "").toLowerCase();
    const summary = (entry.summary ?? "").toLowerCase();
    const text = (entry.text ?? "").toLowerCase();
    const href = (entry.href ?? "").toLowerCase();
    const pageHref = (entry.href ?? "").split("#")[0];
    if (entry.heading === null && pageHref) {
      pageEntryByHref.set(pageHref, entry);
    }

    const titleTokens = new Set(title.match(WORD_SPLIT_RE) ?? []);
    const headingTokens = new Set(heading.match(WORD_SPLIT_RE) ?? []);
    const summaryTokens = new Set(summary.match(WORD_SPLIT_RE) ?? []);
    const textTokens = new Set(text.match(WORD_SPLIT_RE) ?? []);
    const hrefTokens = new Set(href.match(WORD_SPLIT_RE) ?? []);
    const fieldMask = new Map();
    for (const tok of titleTokens) fieldMask.set(tok, (fieldMask.get(tok) ?? 0) | 1);
    for (const tok of headingTokens) fieldMask.set(tok, (fieldMask.get(tok) ?? 0) | 2);
    for (const tok of hrefTokens) fieldMask.set(tok, (fieldMask.get(tok) ?? 0) | 4);
    for (const tok of summaryTokens) fieldMask.set(tok, (fieldMask.get(tok) ?? 0) | 8);
    for (const tok of textTokens) fieldMask.set(tok, (fieldMask.get(tok) ?? 0) | 16);

    for (const tok of fieldMask.keys()) {
      allTokens.add(tok);
      let postings = tokenPostings.get(tok);
      if (!postings) {
        postings = [];
        tokenPostings.set(tok, postings);
      }
      postings.push(i);
      if (tok.length >= 3) {
        docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
      }
    }
    for (const tok of titleTokens) {
      if (tok.length >= 5) headerWords.add(tok);
    }
    for (const tok of headingTokens) {
      if (tok.length >= 5) headerWords.add(tok);
    }
    for (const tok of summaryTokens) {
      if (tok.length >= 5) headerWords.add(tok);
    }

    lowerEntries[i] = {
      title,
      heading,
      summary,
      text,
      href,
      pageHref,
      fieldMask,
      isPage: entry.heading === null,
    };
  }

  stats = {
    docFreq,
    allTokens,
    headerWords: [...headerWords],
    tokenPostings,
    pageEntryByHref,
    totalEntries,
    lowerEntries,
    termCache: new Map(),
    seenMarks: new Uint32Array(index.length),
    queryEpoch: 0,
  };
  INDEX_STATS_CACHE.set(index, stats);
  return stats;
}

/**
 * Smoothed BM25 Inverse Document Frequency multiplier so rare technical
 * identifiers (`ed25519`, `merkle`, `pkce`, `fortnight`, `bandfromtokens`)
 * outweigh ubiquitous corpus words (`model`, `price`, `key`, `rate`).
 *
 * @param {string} term
 * @param {{ docFreq: Map<string, number>, totalEntries: number }} stats
 */
function termIdfMultiplier(term, stats) {
  if (!stats || stats.totalEntries < 8) return 1;
  const stems = variantsOf(term);
  let bestDf = 0;
  for (const s of stems) {
    const df = stats.docFreq.get(s) ?? 0;
    if (df > 0 && (bestDf === 0 || df < bestDf)) {
      bestDf = df;
    }
  }
  if (bestDf === 0) return 1.05;
  const idf = Math.log(1 + (stats.totalEntries - bestDf + 0.5) / (bestDf + 0.5));
  const baseline = Math.log(1 + stats.totalEntries / 6);
  const ratio = idf / Math.max(0.8, baseline);
  return Math.max(0.84, Math.min(1.38, 0.72 + 0.34 * ratio));
}

function trigramDice(a, b) {
  if (Math.abs(a.length - b.length) > 2 || a[0] !== b[0]) return 0;
  const pa = `^${a}$`;
  const pb = `^${b}$`;
  const ga = new Set();
  const gb = new Set();
  for (let i = 0; i <= pa.length - 3; i += 1) ga.add(pa.slice(i, i + 3));
  for (let i = 0; i <= pb.length - 3; i += 1) gb.add(pb.slice(i, i + 3));
  let inter = 0;
  for (const g of ga) {
    if (gb.has(g)) inter += 1;
  }
  return (2 * inter) / (ga.size + gb.size);
}

function isSingleEditOrTransposition(a, b) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1 || a[0] !== b[0]) return false;

  if (la === lb) {
    const diffs = [];
    for (let i = 0; i < la; i += 1) {
      if (a[i] !== b[i]) diffs.push(i);
      if (diffs.length > 2) return false;
    }
    if (diffs.length === 1) return true;
    return (
      diffs.length === 2 &&
      diffs[1] === diffs[0] + 1 &&
      a[diffs[0]] === b[diffs[1]] &&
      a[diffs[1]] === b[diffs[0]]
    );
  }

  const shorter = la < lb ? a : b;
  const longer = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else if (!skipped) {
      skipped = true;
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Resolve single-edit, adjacent-transposition, or high-Dice character 3-gram
 * typo matches against structural corpus vocabulary when a term has zero exact
 * hits in the index.
 *
 * @param {string} term
 * @param {{ docFreq: Map<string, number>, headerWords: string[] } | null} stats
 * @returns {string[]}
 */
function resolveTypoCandidates(term, stats) {
  if (!stats || term.length < 5 || term.includes("/") || term.includes("_")) return [];
  const stems = variantsOf(term);
  for (const s of stems) {
    if (stats.docFreq.has(s) || synonymsOf(s)) return [];
  }

  const matches = [];
  for (let i = 0; i < stats.headerWords.length; i += 1) {
    const target = stats.headerWords[i];
    if (target[0] !== term[0] || Math.abs(target.length - term.length) > 1) continue;
    if (isSingleEditOrTransposition(term, target) || trigramDice(term, target) >= 0.72) {
      matches.push(target);
      if (matches.length >= 2) break;
    }
  }
  return matches;
}

/**
 * Extract raw tokens and substantive domain terms from a user question.
 *
 * @param {string} question
 * @returns {{ rawTerms: string[], substantiveTerms: string[] }}
 */
export function questionTerms(question) {
  // A token with no letter or digit in any script ("------", "&", "...")
  // names nothing in the corpus, and as a pattern it matched every run of
  // spaces, so it is not a term. Words in other scripts are still terms.
  const rawTerms = boundedQuestion(question)
    .split(/\s+/)
    .map(cleanToken)
    .filter((term) => term && WORD_CHAR_RE.test(term));

  const substantiveTerms = rawTerms.filter(
    (term) => !QUESTION_STOP_WORDS.has(term) && (term.length > 1 || /\d/.test(term)),
  );

  return {
    rawTerms,
    substantiveTerms: substantiveTerms.length > 0 ? substantiveTerms : rawTerms.filter((t) => t.length > 2),
  };
}

/**
 * Pre-expand one substantive term into its morphological stems, curated
 * domain synonyms, and typo-tolerant matches with pre-multiplied BM25 IDF
 * weights once per query term (outside the entry loop).
 *
 * @param {string} term
 * @param {{ docFreq: Map<string, number>, headerWords: string[], totalEntries: number } | null} [stats]
 * @returns {Array<{ token: string, multiplier: number }>}
 */
function expandTermCandidates(term, stats = null) {
  if (stats?.termCache?.has(term)) {
    return stats.termCache.get(term);
  }
  const stems = variantsOf(term);
  const isPathToken = term.includes("/");
  /** @type {Array<{ token: string, discount: number }>} */
  const candidates = stems.map((token, idx) => ({
    token,
    discount:
      idx === 0
        ? 1
        : isPathToken && idx === stems.length - 1
          ? 0.95
          : isPathToken
            ? 0.72
            : 0.85,
  }));
  const seen = new Set(stems);
  for (const stem of stems) {
    const synonyms = synonymsOf(stem);
    if (synonyms) {
      for (const syn of synonyms) {
        if (!seen.has(syn)) {
          seen.add(syn);
          candidates.push({ token: syn, discount: 0.78 });
        }
      }
    }
  }

  for (const typo of resolveTypoCandidates(term, stats)) {
    if (!seen.has(typo)) {
      seen.add(typo);
      candidates.push({ token: typo, discount: 0.82 });
    }
  }

  const allTokens = stats?.allTokens ?? null;
  const out = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const { token, discount } = candidates[i];
    if (SIMPLE_WORD_RE.test(token) && allTokens) {
      const forms = [];
      for (let s = 0; s < SUFFIXES.length; s += 1) {
        const form = `${token}${SUFFIXES[s]}`;
        if (allTokens.has(form)) forms.push(form);
      }
      if (forms.length === 0) continue;
      out.push({
        token,
        forms,
        anchorToken: null,
        multiplier: discount * termIdfMultiplier(token, stats),
      });
    } else {
      const subwords = token.match(/[a-z0-9_]{3,}/g);
      if (subwords && allTokens && subwords.some((sw) => !allTokens.has(sw))) {
        continue;
      }
      const anchorToken =
        subwords && subwords.length > 0
          ? stats?.docFreq
            ? subwords.reduce(
                (a, b) => ((stats.docFreq.get(b) ?? Infinity) < (stats.docFreq.get(a) ?? Infinity) ? b : a),
                subwords[0],
              )
            : subwords.reduce((a, b) => (b.length > a.length ? b : a), subwords[0])
          : null;
      if (anchorToken && allTokens && !allTokens.has(anchorToken)) {
        continue;
      }
      out.push({
        token,
        forms: null,
        anchorToken,
        multiplier: discount * termIdfMultiplier(token, stats),
      });
    }
  }
  if (stats?.termCache) {
    stats.termCache.set(term, out);
  }
  return out;
}

/**
 * Score one pre-lowercased index entry against a pre-expanded term candidate list.
 *
 * @param {any} lowerEntry
 * @param {Array<{ token: string, forms: string[] | null, anchorToken: string | null, multiplier: number }>} candidates
 * @returns {number}
 */
function scoreExpandedTerm(lowerEntry, candidates) {
  if (candidates.length === 0) return 0;
  const { title, heading, summary, text, href, fieldMask, isPage } = lowerEntry;
  let best = 0;

  for (let i = 0; i < candidates.length; i += 1) {
    const { token: candidate, forms, anchorToken, multiplier } = candidates[i];
    let score = 0;
    let structuralHit = false;
    if (forms) {
      let mask = 0;
      for (let f = 0; f < forms.length; f += 1) {
        mask |= fieldMask.get(forms[f]) ?? 0;
      }
      if (mask === 0) continue;
      if ((mask & 1) !== 0) {
        score += WEIGHT.title + (title === candidate || title.startsWith(candidate) ? 3 : 0);
        structuralHit = true;
      }
      if ((mask & 2) !== 0) {
        score += WEIGHT.heading + (heading === candidate || heading.startsWith(candidate) ? 2 : 0);
        structuralHit = true;
      }
      if ((mask & 4) !== 0) {
        score += WEIGHT.href;
        structuralHit = true;
      }
      if ((mask & 8) !== 0) {
        score += WEIGHT.summary;
        structuralHit = true;
      }
      if ((mask & 16) !== 0) {
        score += WEIGHT.text;
      }
    } else {
      if (anchorToken && !fieldMask.has(anchorToken)) {
        continue;
      }
      if (matchesField(title, candidate)) {
        score += WEIGHT.title + (title === candidate || title.startsWith(candidate) ? 3 : 0);
        structuralHit = true;
      }
      if (matchesField(heading, candidate)) {
        score += WEIGHT.heading + (heading === candidate || heading.startsWith(candidate) ? 2 : 0);
        structuralHit = true;
      }
      if (matchesField(href, candidate)) {
        score += WEIGHT.href;
        structuralHit = true;
      }
      if (matchesField(summary, candidate)) {
        score += WEIGHT.summary;
        structuralHit = true;
      }
      if (matchesField(text, candidate)) {
        score += WEIGHT.text;
      }
    }
    if (structuralHit && isPage) {
      score += PAGE_BONUS;
    }
    if (score > 0) {
      best = Math.max(best, score * multiplier);
    }
  }
  return best;
}

const MULTI_HOP_RE =
  /\b(vs\.?|versus|compare|comparison|contrasting|difference between|work together|end[\s-]to[\s-]end|overall architecture|across all|combine|combining)\b/i;

/**
 * Union the pre-indexed token posting lists for all expanded query candidates so
 * `scoreEntries` evaluates only the O(k) candidate entries that contain at least
 * one matching token or anchor token, skipping the rest of the corpus.
 *
 * @param {Array<Array<{ forms: string[] | null, anchorToken: string | null }>>} expandedTerms
 * @param {{ tokenPostings?: Map<string, number[]>, seenMarks?: Uint32Array, queryEpoch?: number }} stats
 * @param {number} totalCount
 * @returns {number[] | null}
 */
function collectCandidateIndices(expandedTerms, stats, totalCount) {
  const tokenPostings = stats.tokenPostings;
  if (!tokenPostings) return null;
  let seen = stats.seenMarks;
  let epoch = (stats.queryEpoch ?? 0) + 1;
  if (!seen || seen.length !== totalCount || epoch >= 0xffffffff) {
    seen = new Uint32Array(totalCount);
    stats.seenMarks = seen;
    epoch = 1;
  }
  stats.queryEpoch = epoch;
  const indices = [];

  for (let t = 0; t < expandedTerms.length; t += 1) {
    const candidates = expandedTerms[t];
    for (let c = 0; c < candidates.length; c += 1) {
      const { forms, anchorToken } = candidates[c];
      if (forms) {
        for (let f = 0; f < forms.length; f += 1) {
          const list = tokenPostings.get(forms[f]);
          if (!list) continue;
          for (let k = 0; k < list.length; k += 1) {
            const idx = list[k];
            if (seen[idx] !== epoch) {
              seen[idx] = epoch;
              indices.push(idx);
            }
          }
        }
      } else if (anchorToken) {
        const list = tokenPostings.get(anchorToken);
        if (!list) continue;
        for (let k = 0; k < list.length; k += 1) {
          const idx = list[k];
          if (seen[idx] !== epoch) {
            seen[idx] = epoch;
            indices.push(idx);
          }
        }
      } else {
        return null;
      }
    }
  }

  indices.sort((a, b) => a - b);
  return indices;
}

/**
 * Score the documentation index against a natural-language question and
 * convert the top page candidates into a calibrated probability distribution
 * alongside `none_of_these`, mirroring Sanity's Jev `choice` question.
 *
 * When one entry dominates, only that entry is staged. When two entries split
 * the probability mass (for example 0.52 and 0.24 on a comparison question),
 * both are selected so the answer has both pages in context. When no
 * substantive term lands cleanly, `none_of_these` wins and retrieval is
 * skipped.
 *
 * @param {Array<{ href: string, title: string, heading: string | null, label: string, summary: string, text: string }>} index
 * @param {string} question
 */
export function scoreEntries(index, question) {
  const { rawTerms, substantiveTerms } = questionTerms(question);
  const isMultiHop = MULTI_HOP_RE.test(boundedQuestion(question));
  if (!substantiveTerms.length || !Array.isArray(index) || index.length === 0) {
    return {
      choice: "none_of_these",
      confidence: 1,
      probabilities: { none_of_these: 1 },
      candidates: [],
      selectedEntries: [],
      substantiveTerms,
      rawTerms,
      multiHop: isMultiHop,
    };
  }

  const stats = getIndexStats(index);
  const expandedTerms = substantiveTerms.map((term) => expandTermCandidates(term, stats));
  const candidateIndices = collectCandidateIndices(expandedTerms, stats, index.length);
  const normalizedPhrase = substantiveTerms.join(" ");
  const byPage = new Map();

  const totalToVisit = candidateIndices ? candidateIndices.length : index.length;
  for (let ptr = 0; ptr < totalToVisit; ptr += 1) {
    const at = candidateIndices ? candidateIndices[ptr] : ptr;
    const entry = index[at];
    const lowerEntry = stats.lowerEntries[at];
    let rawScore = 0;
    let matchedCount = 0;

    for (let tIdx = 0; tIdx < expandedTerms.length; tIdx += 1) {
      const termScore = scoreExpandedTerm(lowerEntry, expandedTerms[tIdx]);
      if (termScore > 0) {
        rawScore += termScore;
        matchedCount += 1;
      }
    }

    if (matchedCount === 0) continue;

    // Multi-term coverage bonus: an entry matching 3 of 3 substantive terms
    // should pull sharply ahead of an entry matching 1 of 3. Conversely, when
    // a long prompt (3+ substantive terms) matches only a low fraction of words,
    // dampen the score so out-of-scope prompts lose to `none_of_these`.
    const coverage = matchedCount / substantiveTerms.length;
    const lowCoveragePenalty = isMultiHop
      ? 1
      : substantiveTerms.length >= 4 && matchedCount === 1
        ? 0.25
        : substantiveTerms.length >= 5 && matchedCount === 2
          ? 0.55
          : substantiveTerms.length === 3 && matchedCount === 1
            ? 0.45
            : 1;
    let totalScore = rawScore * (0.65 + 0.75 * coverage) * lowCoveragePenalty;

    if (normalizedPhrase.length >= 5) {
      if (lowerEntry.title.includes(normalizedPhrase) || lowerEntry.heading.includes(normalizedPhrase)) {
        totalScore += 9;
      } else if (lowerEntry.summary.includes(normalizedPhrase)) {
        totalScore += 4;
      }
    }

    const pageHref = lowerEntry.pageHref;
    const current = byPage.get(pageHref);
    if (!current) {
      byPage.set(pageHref, {
        pageHref,
        bestEntry: entry,
        bestScore: totalScore,
        matchedCount,
        coverage,
        sections: entry.heading ? [entry] : [],
        pageEntry: stats.pageEntryByHref?.get(pageHref) ?? (entry.heading === null ? entry : null),
        at,
      });
    } else {
      if (entry.heading === null) current.pageEntry = entry;
      else current.sections.push(entry);

      if (totalScore > current.bestScore) {
        current.bestEntry = entry;
        current.bestScore = totalScore;
        current.matchedCount = Math.max(current.matchedCount, matchedCount);
        current.coverage = Math.max(current.coverage, coverage);
      }
    }
  }

  if (byPage.size === 0) {
    return {
      choice: "none_of_these",
      confidence: 0.96,
      probabilities: { none_of_these: 1 },
      candidates: [],
      selectedEntries: [],
      substantiveTerms,
      rawTerms,
      multiHop: isMultiHop,
    };
  }

  const rankedPages = [...byPage.values()]
    .sort((a, b) => b.bestScore - a.bestScore || a.at - b.at)
    .slice(0, 4);

  const topScore = rankedPages[0].bestScore;

  // `none_of_these` competes directly as an option in the softmax distribution
  // with a baseline threshold logit (5.5). A weak single-word body hit (score
  // ~2) loses to `none_of_these`, while a title, heading, or multi-term hit
  // (score 8 to 35+) cleanly dominates.
  const noneScore = 6.5;
  const maxLogit = Math.max(topScore, noneScore);
  const temperature = Math.max(3.2, maxLogit * 0.24);

  const entryWeights = rankedPages.map((item) => Math.exp((item.bestScore - maxLogit) / temperature));
  const noneWeight = Math.exp((noneScore - maxLogit) / temperature);
  const totalWeight = entryWeights.reduce((acc, w) => acc + w, 0) + noneWeight;

  /** @type {Record<string, number>} */
  const probabilities = {};
  const candidates = rankedPages.map((item, idx) => {
    const prob = round3(entryWeights[idx] / totalWeight);
    probabilities[item.bestEntry.href] = prob;
    return {
      href: item.bestEntry.href,
      pageHref: item.pageHref,
      title: item.bestEntry.title,
      heading: item.bestEntry.heading,
      label: item.bestEntry.label,
      summary: item.bestEntry.summary,
      text: item.bestEntry.text,
      pageSummary: item.pageEntry?.summary ?? item.bestEntry.summary,
      probability: prob,
      score: round2(item.bestScore),
      matchedCount: item.matchedCount,
      coverage: round2(item.coverage),
    };
  });

  const assignedSum = candidates.reduce((acc, c) => acc + c.probability, 0);
  const noneProb = round3(Math.max(0.005, 1 - assignedSum));
  probabilities.none_of_these = noneProb;

  const primary = candidates[0];
  const secondary = candidates[1] ?? null;
  const tertiary = candidates[2] ?? null;

  if (!primary || noneProb > primary.probability || primary.score < noneScore) {
    return {
      choice: "none_of_these",
      confidence: round3(Math.max(noneProb, 0.6)),
      probabilities,
      candidates,
      selectedEntries: [],
      substantiveTerms,
      rawTerms,
      multiHop: isMultiHop,
    };
  }

  const selectedEntries = [primary];
  // Split-probability rule from Sanity's post: when a second entry carries
  // meaningful probability mass (at least 0.16 and at least 22% of primary, or
  // 0.08 / 12% on explicit comparison / multi-hop queries), stage both entries
  // so multi-concept questions have both sources ready.
  const secondaryQualifies =
    secondary &&
    secondary.pageHref !== primary.pageHref &&
    ((secondary.probability >= 0.16 && secondary.probability >= primary.probability * 0.22) ||
      (isMultiHop && secondary.score >= noneScore && secondary.score >= primary.score * 0.2));

  if (secondaryQualifies) {
    selectedEntries.push(secondary);
    if (
      isMultiHop &&
      tertiary &&
      tertiary.pageHref !== primary.pageHref &&
      tertiary.pageHref !== secondary.pageHref &&
      tertiary.score >= noneScore &&
      tertiary.score >= primary.score * 0.18
    ) {
      selectedEntries.push(tertiary);
    }
  }

  const capturedMass = selectedEntries.reduce((acc, c) => acc + c.probability, 0);
  const confidence = round3(Math.min(0.99, capturedMass / Math.max(0.01, 1 - noneProb * 0.5)));

  return {
    choice: primary.href,
    confidence,
    probabilities,
    candidates,
    selectedEntries,
    substantiveTerms,
    rawTerms,
    multiHop: isMultiHop,
  };
}

/**
 * Second bundled decision: which source surface the question requires.
 * Mirrors Sanity's `knowledge_base | dataset | both | neither` choice over
 * Vitna's corpus (`docs_index | api_reference | both | neither`).
 *
 * @param {Array<{ href: string, pageHref: string, label: string }>} selectedEntries
 * @param {string} question
 * @param {string} taskClass
 */
export function chooseSource(selectedEntries, question, taskClass) {
  const lower = String(question ?? "").toLowerCase();
  if (!selectedEntries || selectedEntries.length === 0) {
    if (taskClass === "chitchat") {
      return {
        choice: "neither",
        confidence: 0.98,
        probabilities: { neither: 0.98, docs_index: 0.01, api_reference: 0.01, both: 0 },
        reason: "conversational turn needs no documentation retrieval",
      };
    }
    return {
      choice: "neither",
      confidence: 0.88,
      probabilities: { neither: 0.88, docs_index: 0.08, api_reference: 0.04, both: 0 },
      reason: "no corpus entry cleared the match threshold (none_of_these)",
    };
  }

  const hasApiEntry = selectedEntries.some(
    (entry) =>
      entry.pageHref.startsWith("/docs/api/") ||
      entry.pageHref.startsWith("/docs/web/") ||
      entry.pageHref.startsWith("/docs/search/") ||
      entry.pageHref.startsWith("/docs/unblocker/"),
  );
  const hasConceptualEntry = selectedEntries.some(
    (entry) =>
      !entry.pageHref.startsWith("/docs/api/") &&
      !entry.pageHref.startsWith("/docs/web/") &&
      !entry.pageHref.startsWith("/docs/search/") &&
      !entry.pageHref.startsWith("/docs/unblocker/"),
  );
  const hasApiSignal =
    /\/api\/v1|\b(endpoint|http|status|header|curl|get|post|json|query param|response|request)\b/.test(lower);

  if ((hasApiEntry && hasConceptualEntry) || (hasConceptualEntry && hasApiSignal)) {
    return {
      choice: "both",
      confidence: 0.89,
      probabilities: { both: 0.76, docs_index: 0.14, api_reference: 0.09, neither: 0.01 },
      reason: "spans conceptual documentation and HTTP API reference",
    };
  }

  if (hasApiEntry) {
    return {
      choice: "api_reference",
      confidence: 0.92,
      probabilities: { api_reference: 0.84, both: 0.11, docs_index: 0.04, neither: 0.01 },
      reason: "targets an API endpoint, parameter table, or wire response",
    };
  }

  return {
    choice: "docs_index",
    confidence: 0.93,
    probabilities: { docs_index: 0.86, both: 0.09, api_reference: 0.04, neither: 0.01 },
    reason: "grounded in conceptual, CLI, routing, or operational prose",
  };
}

/**
 * Default zero-dependency Switchyard tier heuristic used when a caller does
 * not pass a full Switchyard config/router into `routeQuestion` or
 * `speculateDocs`.
 *
 * @param {string} text
 */
function defaultClassifyAndRoute(text) {
  const lower = text.toLowerCase();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 6 && /^(hi|hello|hey|thanks|thank|ok|okay|cool|great|nice)\b/i.test(text)) {
    return {
      tier: "light",
      model: "deepseek/deepseek-v4.1-flash",
      effort: "none",
      taskClass: "chitchat",
      difficulty: 4,
      adjusted: 4,
      precision: 0,
      reasons: [{ id: "greeting", points: -12 }],
      why: ["difficulty 4 -> light/none"],
      attempts: [{ model: "deepseek/deepseek-v4.1-flash", effort: "none" }],
      outputTokens: 160,
      turnUsd: 0.00012,
    };
  }

  const hardHits = (
    lower.match(
      /\b(prove|proof|invariant|invariants|distributed|concurrency|race condition|deadlock|architecture|design|trade-off|tradeoff|multi-step|exhaustive|formal|rigorous)\b/g,
    ) ?? []
  ).length;
  const analysisHits = (
    lower.match(/\b(compare|contrast|evaluate|analyze|analyse|implications|strategy|root cause|diagnose)\b/g) ?? []
  ).length;
  const codeHits = (
    lower.match(/\b(code|function|script|sql|python|typescript|javascript|rust|dockerfile|regex|refactor)\b/g) ?? []
  ).length;

  let difficulty = 16 + hardHits * 16 + analysisHits * 10 + codeHits * 10 + Math.min(18, Math.floor(words.length / 8) * 4);
  difficulty = Math.max(4, Math.min(96, difficulty));

  const taskClass = hardHits >= 2 ? "reasoning" : codeHits > 0 ? "code" : analysisHits > 0 ? "analysis" : "qa";
  const precision = /\b(exact|exactly|verbatim|cite|citation|audit|strictly)\b/.test(lower) ? 1 : 0;

  if (difficulty >= 58) {
    return {
      tier: "strong",
      model: "anthropic/claude-sonnet-4.5",
      effort: difficulty >= 76 ? "high" : "medium",
      taskClass,
      difficulty,
      adjusted: difficulty,
      precision,
      reasons: [{ id: taskClass, points: difficulty - 16 }],
      why: [`difficulty ${difficulty} -> strong/${difficulty >= 76 ? "high" : "medium"}`],
      attempts: [{ model: "anthropic/claude-sonnet-4.5", effort: difficulty >= 76 ? "high" : "medium" }],
      outputTokens: 900,
      turnUsd: 0.0042,
    };
  }

  if (difficulty >= 32) {
    return {
      tier: "standard",
      model: "deepseek/deepseek-v4.1",
      effort: "low",
      taskClass,
      difficulty,
      adjusted: difficulty,
      precision,
      reasons: [{ id: taskClass, points: difficulty - 16 }],
      why: [`difficulty ${difficulty} -> standard/low`],
      attempts: [
        { model: "deepseek/deepseek-v4.1", effort: "low" },
        { model: "anthropic/claude-sonnet-4.5", effort: "low" },
      ],
      outputTokens: 500,
      turnUsd: 0.00095,
    };
  }

  return {
    tier: "light",
    model: "deepseek/deepseek-v4.1-flash",
    effort: "low",
    taskClass,
    difficulty,
    adjusted: difficulty,
    precision,
    reasons: [],
    why: [`difficulty ${difficulty} -> light/low`],
    attempts: [
      { model: "deepseek/deepseek-v4.1-flash", effort: "low" },
      { model: "deepseek/deepseek-v4.1", effort: "low" },
    ],
    outputTokens: 350,
    turnUsd: 0.00045,
  };
}

/**
 * Third bundled decision: run Switchyard's deterministic feature extractor and
 * policy engine (or the built-in zero-dependency Switchyard scorer) to select
 * `(tier, model, effort)` with full reason codes, plus the knowledge-grounded
 * tier note from Sanity's post (when pre-staged docs already hold the answer,
 * a fast/small tier can answer directly).
 *
 * @param {string} question
 * @param {{ choice: string, confidence: number, selectedEntries: Array<any> }} entryDecision
 * @param {{ choice: string }} sourceDecision
 * @param {any} [config]
 */
export function routeQuestion(question, entryDecision, sourceDecision, config, precomputedBase = null) {
  const text = String(question ?? "").trim();
  const base =
    precomputedBase ??
    (config && typeof config.evaluate === "function"
      ? config.evaluate(text, config)
      : defaultClassifyAndRoute(text));

  const knowledgeFastPath =
    entryDecision.selectedEntries.length > 0 &&
    entryDecision.confidence >= 0.55 &&
    base.difficulty < 45;

  return {
    ...base,
    knowledgeFastPath,
    sourceMode: sourceDecision.choice,
  };
}

/**
 * Run all three speculative decisions (entry choice + probabilities, source
 * choice, and Switchyard model route) and stage the matched corpus snippets in
 * one synchronous in-process pass.
 *
 * @param {Array<{ href: string, title: string, heading: string | null, label: string, summary: string, text: string }>} index
 * @param {string} question
 * @param {{ config?: any }} [options]
 */
export function speculateDocs(index, question, options = {}) {
  const t0 = nowMs();
  const config = options.config;
  const trimmed = boundedQuestion(question);

  const entryDecision = scoreEntries(index, trimmed);
  const prelim =
    config && typeof config.evaluate === "function"
      ? config.evaluate(trimmed, config)
      : defaultClassifyAndRoute(trimmed);

  const sourceDecision = chooseSource(entryDecision.selectedEntries, trimmed, prelim.taskClass);
  const routeDecision = routeQuestion(trimmed, entryDecision, sourceDecision, config, prelim);

  const stagedContext = entryDecision.selectedEntries.map((entry) => ({
    href: entry.href,
    pageHref: entry.pageHref,
    title: entry.title,
    heading: entry.heading,
    label: entry.label,
    summary: entry.summary,
    text: entry.text,
    probability: entry.probability,
  }));

  const elapsedMs = Math.max(0.1, round2(nowMs() - t0));

  return {
    question: trimmed,
    normalizedKey: trimmed.toLowerCase().replace(/\s+/g, " "),
    decisionMs: elapsedMs,
    speculationCostUsd: 0,
    keystrokesSentExternally: 0,
    entry: entryDecision,
    source: sourceDecision,
    route: routeDecision,
    stagedContext,
  };
}

/**
 * Session cache for debounced keystroke speculations. Records every keystroke
 * pause so when the user presses Enter we know whether the context was already
 * staged during typing (`cacheHit: true`) and how much waterfall latency and
 * Jev speculation spend was saved.
 */
export class SpeculationCache {
  constructor(maxEntries = 64) {
    this.maxEntries = maxEntries;
    /** @type {Map<string, any>} */
    this.entries = new Map();
    this.speculationCount = 0;
    this.totalDecisionMs = 0;
  }

  /**
   * Normalize a question string into a lookup key.
   * @param {string} question
   */
  static keyOf(question) {
    return boundedQuestion(question).toLowerCase().replace(/\s+/g, " ");
  }

  /**
   * Run and store a speculative decision on a debounced keystroke pause.
   *
   * @param {Array<any>} index
   * @param {string} question
   * @param {{ config?: any }} [options]
   */
  speculate(index, question, options = {}) {
    const key = SpeculationCache.keyOf(question);
    if (!key) return null;

    const existing = this.entries.get(key);
    if (existing) {
      return { ...existing, fromCache: true };
    }

    const prepared = speculateDocs(index, question, options);
    this.speculationCount += 1;
    this.totalDecisionMs = round2(this.totalDecisionMs + prepared.decisionMs);

    const record = {
      ...prepared,
      speculationIndex: this.speculationCount,
      fromCache: false,
    };

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }
    this.entries.set(key, record);
    return record;
  }

  /**
   * Resolve a submitted question against the speculation cache. A hit occurs
   * when either the exact normalized question was already speculated OR the
   * most recent prefix speculation selected the exact same corpus entries.
   *
   * @param {Array<any>} index
   * @param {string} question
   * @param {{ config?: any }} [options]
   */
  resolveAtSubmit(index, question, options = {}) {
    const key = SpeculationCache.keyOf(question);
    const exact = this.entries.get(key);
    if (exact) {
      return {
        prepared: exact,
        cacheHit: true,
        matchType: "exact",
        speculationCount: this.speculationCount,
        waterfallAtSubmitMs: 0,
      };
    }

    const fresh = speculateDocs(index, question, options);
    const freshHrefs = fresh.entry.selectedEntries.map((e) => e.href).join("|");

    // Check if the latest prefix speculation already staged the exact same
    // corpus entries (for example the user typed a trailing "?" and hit Enter
    // before the 200 ms debounce fired).
    let prefixMatch = null;
    for (const [, cached] of this.entries) {
      const cachedHrefs = cached.entry.selectedEntries.map((e) => e.href).join("|");
      if (freshHrefs && cachedHrefs === freshHrefs) {
        prefixMatch = cached;
      }
    }

    if (prefixMatch) {
      return {
        prepared: { ...fresh, decisionMs: prefixMatch.decisionMs },
        cacheHit: true,
        matchType: "same_entries",
        speculationCount: this.speculationCount,
        waterfallAtSubmitMs: 0,
      };
    }

    this.speculationCount += 1;
    this.entries.set(key, fresh);
    return {
      prepared: fresh,
      cacheHit: false,
      matchType: "cold",
      speculationCount: this.speculationCount,
      waterfallAtSubmitMs: fresh.decisionMs,
    };
  }

  reset() {
    this.entries.clear();
    this.speculationCount = 0;
    this.totalDecisionMs = 0;
  }
}

/**
 * Build the side-by-side latency, cost, and privacy receipt comparing:
 *   1. Vitna Speculative (in-process Switchyard + pre-compiled corpus index)
 *   2. Sanity 0.5s Agent (TypeSafe Jev API + Cerebras)
 *   3. Traditional Agent Waterfall (Claude Haiku tool call + KB fetch)
 *
 * @param {{
 *   decisionMs: number,
 *   prefetchMs?: number,
 *   generationTtftMs?: number,
 *   speculationCount?: number,
 *   cacheHit?: boolean,
 *   jevShadow?: any
 * }} params
 */
export function buildBenchmarkReceipt({
  decisionMs,
  prefetchMs = 0,
  generationTtftMs = 4,
  speculationCount = 1,
  cacheHit = true,
  jevShadow = null,
}) {
  const pauses = Math.max(1, speculationCount);
  const vitnaWaterfallAtEnterMs = cacheHit ? 0 : round2(decisionMs + prefetchMs);
  const vitnaPerceivedMs = round2(vitnaWaterfallAtEnterMs + generationTtftMs);

  const sanityPerPauseCostUsd = SANITY_BENCHMARK.speculationCostUsd;
  const sanityTotalSpeculationUsd = Number((pauses * sanityPerPauseCostUsd).toFixed(5));
  const sanityWaterfallAtEnterMs = cacheHit ? 0 : SANITY_BENCHMARK.jevBundled3QuestionMs + SANITY_BENCHMARK.kbFetchMs;
  const sanityPerceivedMs = sanityWaterfallAtEnterMs + SANITY_BENCHMARK.cerebrasTtftMs;

  const traditionalWaterfallAtEnterMs = SANITY_BENCHMARK.haikuToolCallMs + SANITY_BENCHMARK.kbFetchMs;
  const traditionalPerceivedMs = traditionalWaterfallAtEnterMs + SANITY_BENCHMARK.cerebrasTtftMs;

  return {
    speculationCount: pauses,
    cacheHit,
    savedAtSubmitMs: cacheHit
      ? SANITY_BENCHMARK.haikuToolCallMs + SANITY_BENCHMARK.kbFetchMs
      : Math.round(SANITY_BENCHMARK.haikuToolCallMs - decisionMs),
    vitna: {
      label: "Vitna speculative (Switchyard + local index)",
      decisionPerPauseMs: decisionMs,
      prefetchMs: round2(prefetchMs),
      waterfallAtEnterMs: vitnaWaterfallAtEnterMs,
      generationTtftMs: round2(generationTtftMs),
      perceivedTotalMs: vitnaPerceivedMs,
      speculationCostUsd: 0,
      externalKeystrokeLeakage: "0 chars (in-process)",
    },
    sanityJev: {
      label: "Sanity 0.5s agent (TypeSafe Jev + Cerebras)",
      decisionPerPauseMs: SANITY_BENCHMARK.jevBundled3QuestionMs,
      singleChoiceMs: SANITY_BENCHMARK.jevSingleChoiceMs,
      prefetchMs: SANITY_BENCHMARK.kbFetchMs,
      waterfallAtEnterMs: sanityWaterfallAtEnterMs,
      generationTtftMs: SANITY_BENCHMARK.cerebrasTtftMs,
      perceivedTotalMs: sanityPerceivedMs,
      speculationCostUsd: sanityTotalSpeculationUsd,
      externalKeystrokeLeakage: `${pauses} debounced prefix${pauses === 1 ? "" : "es"} sent to Jev API`,
    },
    traditional: {
      label: "Traditional waterfall (Haiku tool call + fetch)",
      decisionPerPauseMs: SANITY_BENCHMARK.haikuToolCallMs,
      prefetchMs: SANITY_BENCHMARK.kbFetchMs,
      waterfallAtEnterMs: traditionalWaterfallAtEnterMs,
      generationTtftMs: SANITY_BENCHMARK.cerebrasTtftMs,
      perceivedTotalMs: traditionalPerceivedMs,
    },
    jevShadow,
  };
}

/**
 * Synthesize a grounded, citation-backed answer directly from the pre-staged
 * documentation entries and optional full page details (`blocks` from
 * `app/docs/corpus.ts`).
 *
 * Works deterministically offline and in the browser with zero external API
 * keys, and pairs with upstream LLM streaming when configured.
 *
 * @param {string} question
 * @param {ReturnType<typeof speculateDocs>} speculation
 * @param {Record<string, { title: string, summary: string, paragraphs?: string[], codeBlocks?: Array<{ lang?: string, code: string }>, tables?: Array<{ head: string[], rows: string[][] }> }>} [pageDetailsByHref]
 */
export function synthesizeGroundedAnswer(question, speculation, pageDetailsByHref = {}) {
  const selected = speculation.entry.selectedEntries;
  if (!selected || selected.length === 0) {
    return {
      status: "withheld",
      headline: "No documentation entry matched closely enough to stage (`none_of_these`).",
      body: [
        "Rather than guessing or hallucinating from unrelated prose, the speculative selector assigned top probability to `none_of_these` and skipped retrieval.",
        "Try naming an endpoint (`/api/v1/tape`), a concept (`attestation`, `reference rate`, `spread`, `price period`), a CLI command (`vitna verify`), or a Switchyard rule.",
      ],
      codeBlock: null,
      table: null,
      citations: [],
    };
  }

  const primary = selected[0];
  const secondary = selected[1] ?? null;
  const primaryDetails = pageDetailsByHref[primary.pageHref] ?? null;
  const secondaryDetails = secondary ? (pageDetailsByHref[secondary.pageHref] ?? null) : null;

  const headline = primary.heading ? `${primary.title}: ${primary.heading}` : primary.title;

  /** @type {string[]} */
  const body = [];
  if (primary.summary) {
    body.push(primary.summary);
  }
  if (primary.text && primary.text !== primary.summary) {
    const extra = primary.text.startsWith(primary.summary)
      ? primary.text.slice(primary.summary.length).trim()
      : primary.text;
    if (extra) body.push(extra);
  } else if (primaryDetails?.paragraphs?.length) {
    for (const p of primaryDetails.paragraphs.slice(0, 2)) {
      if (!body.includes(p)) body.push(p);
    }
  }

  for (let i = 1; i < selected.length; i += 1) {
    const extraEntry = selected[i];
    const secTitle = extraEntry.heading ? `${extraEntry.title} (${extraEntry.heading})` : extraEntry.title;
    const secText = extraEntry.summary || extraEntry.text;
    if (secText) {
      body.push(`From ${secTitle}: ${secText}`);
    }
  }

  const codeBlock =
    primaryDetails?.codeBlocks?.[0] ??
    secondaryDetails?.codeBlocks?.[0] ??
    null;

  const table =
    primaryDetails?.tables?.[0] ??
    secondaryDetails?.tables?.[0] ??
    null;

  const citations = selected.map((entry) => ({
    href: entry.href,
    pageHref: entry.pageHref,
    label: entry.label,
    title: entry.heading ? `${entry.title} / ${entry.heading}` : entry.title,
    probability: entry.probability,
  }));

  return {
    status: "grounded",
    headline,
    body,
    codeBlock,
    table,
    citations,
  };
}
