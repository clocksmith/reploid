/**
 * On-device two-version policy comparison, exact UTF-16 sentence quotation, conflict detection,
 * explicit abstention, and pre-send peer disclosure (aligned with Doppler's policy-qa.js).
 */
export type PolicyVersionId = 'v1' | 'v2';

export type PolicyPassage = {
  readonly id: string;
  readonly versionId: PolicyVersionId;
  readonly index: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
};

export type DurationSignal = {
  readonly raw: string;
  readonly amount: number;
  readonly unit: string;
  readonly qualifier: string | null;
  readonly canonical: string;
  readonly approxHours: number;
};

export type NumericSignal = { readonly raw: string; readonly value: number };

export type ClaimSignals = {
  readonly durations: ReadonlyArray<DurationSignal>;
  readonly amounts: ReadonlyArray<NumericSignal>;
  readonly percentages: ReadonlyArray<NumericSignal>;
  readonly timingPhrase: string | null;
  readonly polarity: 'positive' | 'negative' | 'neutral';
  readonly costFree: boolean;
};

export type PolicyCitation = PolicyPassage & {
  readonly versionLabel: string;
  readonly score: number;
  readonly signals: ClaimSignals;
};

export type PolicyComparisonStatus = 'agree' | 'disagree' | 'single_version' | 'abstain';

export type PolicyComparisonResult = {
  readonly question: string;
  readonly status: PolicyComparisonStatus;
  readonly statusLabel: string;
  readonly abstained: boolean;
  readonly answer: string;
  readonly citations: ReadonlyArray<PolicyCitation>;
  readonly disagreement: { readonly kind: string; readonly v1Summary: string; readonly v2Summary: string } | null;
  readonly elapsedMs: number;
};

export type PolicyPresetId = 'cancellation-disagreement' | 'retention-agreement' | 'deadline-abstention';

export type PolicyPreset = {
  readonly id: PolicyPresetId;
  readonly label: string;
  readonly question: string;
  readonly v1Text: string;
  readonly v2Text: string;
};

export type PolicyScorer = {
  score(input: {
    readonly question: string;
    readonly passages: ReadonlyArray<PolicyPassage>;
    readonly versionId: PolicyVersionId;
  }): Promise<ReadonlyArray<number>>;
};

export type PeerDisclosurePayload = {
  readonly peerId: string;
  readonly peerLabel: string;
  readonly scope: 'passages' | 'full';
  readonly byteLength: number;
  readonly charLength: number;
  readonly text: string;
  readonly warning: string;
};

export const POLICY_PRESETS: ReadonlyArray<PolicyPreset> = [
  {
    id: 'cancellation-disagreement',
    label: 'Cancellation deadline conflict',
    question: 'What is the cancellation deadline?',
    v1Text: [
      'Service Terms (2025 Revision).',
      'All annual invoices are settled in USD.',
      'You may cancel within 14 days of purchase for a full refund.',
      'Support operates Monday through Friday from 9am to 5pm ET.',
    ].join('\n'),
    v2Text: [
      'Service Terms (2026 Revision).',
      'Enterprise uptime targets 99.9% monthly availability.',
      'Customers may cancel within 30 days of purchase for a full refund.',
      'Billing receipts are delivered to the account owner email.',
    ].join('\n'),
  },
  {
    id: 'retention-agreement',
    label: 'Retention agreement',
    question: 'How long are audit logs retained?',
    v1Text: 'Compliance Policy.\nSecurity audit logs are retained for 90 days in immutable storage.',
    v2Text: 'Compliance Update.\nWe retain audit logs for 90 days before scheduled rotation.',
  },
  {
    id: 'deadline-abstention',
    label: 'Unstated deadline (abstain)',
    question: 'What is the cancellation deadline?',
    v1Text: 'Cancellation requests must be submitted through the online billing portal.\nReceipts are emailed automatically.',
    v2Text: 'Cancellation requests require owner confirmation by email.\nSupport operates Monday through Friday.',
  },
];

const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'either',
  'for', 'from', 'how', 'if', 'in', 'into', 'is', 'it', 'its', 'long', 'many', 'may',
  'much', 'must', 'neither', 'of', 'on', 'or', 'our', 'per', 'should', 'that', 'the',
  'their', 'this', 'to', 'under', 'version', 'versions', 'was', 'what', 'when', 'where',
  'which', 'who', 'will', 'with', 'would', 'you', 'your',
]);

const STEM_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(cancel(?:l)?(?:ed|ing|ation|ations)?)$/, 'cancel'],
  [/^(refund(?:s|ed|ing|able)?)$/, 'refund'],
  [/^(non[-\s]?refund(?:able)?)$/, 'nonrefund'],
  [/^(terminat(?:e|ed|es|ing|ion))$/, 'terminat'],
  [/^(renew(?:s|ed|ing|al|als)?)$/, 'renew'],
  [/^(notic(?:e|es|ed)|notif(?:y|ied|ication))$/, 'notic'],
  [/^(deadlin(?:e|es))$/, 'deadlin'],
  [/^(retain(?:s|ed|ing)?|retention)$/, 'retain'],
  [/^(delet(?:e|ed|es|ing|ion))$/, 'delet'],
  [/^(export(?:s|ed|ing)?)$/, 'export'],
  [/^(permitt?(?:ed|ing)?|allow(?:s|ed|ing)?)$/, 'allow'],
  [/^(prohibit(?:s|ed|ing)?|forbid(?:s|den)?)$/, 'prohibit'],
  [/^(fee|fees)$/, 'fee'],
  [/^(day|days)$/, 'day'],
  [/^(hour|hours)$/, 'hour'],
  [/^(week|weeks)$/, 'week'],
  [/^(month|months)$/, 'month'],
  [/^(year|years)$/, 'year'],
  [/^(log|logs)$/, 'log'],
];

const QUESTION_FOCUS_MAP: Record<string, ReadonlyArray<string>> = {
  deadline: ['deadlin', 'day', 'hour', 'week', 'month', 'before', 'prior', 'within', 'notice', 'at any time', 'immediately', 'end of'],
  fee: ['$', '%', 'fee', 'cost', 'charge', 'free', 'waived', 'prorated', 'refund', 'nonrefund'],
  permission: ['allow', 'prohibit', 'cannot', 'may not', 'must not', 'without', 'require', 'optional'],
};

const WORD_TO_NUM: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, fourteen: 14, fifteen: 15, thirty: 30, forty: 40, sixty: 60, ninety: 90,
};

function stemToken(token: string): string {
  for (const [pattern, replacement] of STEM_RULES) {
    if (pattern.test(token)) return replacement;
  }
  if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export function tokenizePolicyText(text: string): string[] {
  const cleaned = String(text || '').toLowerCase().replace(/non[-\s]+refundable/g, 'nonrefund');
  const raw = cleaned.match(/[a-z0-9$%]+/g) || [];
  return raw.map(stemToken).filter((token) => token.length > 1 && !STOPWORDS.has(token));
}

function detectQuestionType(question: string): 'deadline' | 'fee' | 'retention' | 'permission' | 'general' {
  const lower = String(question || '').toLowerCase();
  if (/\b(deadline|cutoff|cut-off|latest|by when|how much notice|how long before|within how many)\b/.test(lower)) return 'deadline';
  if (/\b(how much|fee|cost|price|charge|penalt|refund amount|percentage)\b/.test(lower)) return 'fee';
  if (/\b(retain|keep|stor|delet|eras|how long)\b/.test(lower)) return 'retention';
  if (/\b(can|may|allow|permit|prohibit|require|must|optional|eligible|refundable)\b/.test(lower)) return 'permission';
  return 'general';
}

function parseNumericToken(raw: string): number | null {
  const lower = String(raw).toLowerCase();
  const wordVal = WORD_TO_NUM[lower];
  if (wordVal !== undefined) return wordVal;
  const parsed = Number(lower.replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractClaimSignals(passageText: string): ClaimSignals {
  const text = String(passageText || '');
  const lower = text.toLowerCase();
  const durations: DurationSignal[] = [];
  const durationRe = /\b(\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|fifteen|thirty|sixty|ninety)[-\s]+(?:(calendar|business|working)\s+)?(hour|hours|hr|hrs|day|days|week|weeks|month|months|year|years)\b/gi;
  for (const match of text.matchAll(durationRe)) {
    const rawAmount = match[1];
    const unitToken = match[3];
    if (!rawAmount || !unitToken) continue;
    const amount = parseNumericToken(rawAmount);
    if (amount === null) continue;
    const qualifier = match[2] ? match[2].toLowerCase() : null;
    const rawUnit = unitToken.toLowerCase().replace(/s$/, '');
    const unit = rawUnit === 'hr' ? 'hour' : rawUnit;
    const dayScale = unit === 'hour' ? 1 / 24 : unit === 'day' ? 1 : unit === 'week' ? 7 : unit === 'month' ? 30 : 365;
    durations.push({
      raw: match[0],
      amount,
      unit,
      qualifier,
      canonical: `${amount} ${qualifier ? `${qualifier} ` : ''}${unit}${amount === 1 ? '' : 's'}`,
      approxHours: Math.round(amount * dayScale * 24 * 100) / 100,
    });
  }

  const amounts: NumericSignal[] = Array.from(text.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g), (match) => ({
    raw: match[0],
    value: Number((match[1] ?? '0').replace(/,/g, '')),
  }));
  const percentages: NumericSignal[] = Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*%/g), (match) => ({
    raw: match[0],
    value: Number(match[1] ?? '0'),
  }));

  let timingPhrase: string | null = null;
  if (/\bat any time\b/.test(lower)) timingPhrase = 'at any time';
  else if (/\bimmediately\b|\bupon receipt\b/.test(lower)) timingPhrase = 'immediately';
  else if (/\bend of (?:the )?(?:current )?(?:billing|subscription|service) (?:cycle|period|term)\b/.test(lower)) {
    timingPhrase = 'end of billing period';
  }

  let polarity: ClaimSignals['polarity'] = 'neutral';
  const negativeRe = /\b(not permitted|not allowed|prohibited|forbidden|non[-\s]?refundable|no refunds?|cannot|may not|must not|does not allow|do not allow|excluded from)\b/;
  const positiveRe = /\b(is permitted|are permitted|is allowed|are allowed|may cancel|full refund|partial refund|refundable|permitted for)\b/;
  if (negativeRe.test(lower) && !positiveRe.test(lower)) polarity = 'negative';
  else if (positiveRe.test(lower) && !negativeRe.test(lower)) polarity = 'positive';

  let costFree = /\b(no cancellation fee|free of charge|without fee|without penalty|waived)\b/.test(lower);
  if (costFree && amounts.some((item) => item.value > 0)) costFree = false;

  return { durations, amounts, percentages, timingPhrase, polarity, costFree };
}

function hasAnswerBearingDetail(questionType: string, passageText: string, signals: ClaimSignals): boolean {
  const lower = passageText.toLowerCase();
  if (questionType === 'deadline' || questionType === 'retention') {
    return signals.durations.length > 0
      || signals.timingPhrase !== null
      || /\b(prior to|before renewal|after purchase|before shipment|within \w+ of)\b/.test(lower);
  }
  if (questionType === 'fee') {
    return signals.amounts.length > 0 || signals.percentages.length > 0 || signals.costFree
      || /\b(non[-\s]?refundable|full refund|prorated)\b/.test(lower);
  }
  if (questionType === 'permission') {
    return signals.polarity !== 'neutral' || signals.durations.length > 0
      || /\b(require[sd]?|mandatory|optional|permitted|allowed|prohibited|must|only if)\b/.test(lower);
  }
  return true;
}

function splitLineFallback(line: string, offset: number): Array<{ readonly start: number; readonly end: number }> {
  const out: Array<{ readonly start: number; readonly end: number }> = [];
  let start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 === line.length || /\s/.test(line[i + 1] ?? ''))) {
      out.push({ start: offset + start, end: offset + i + 1 });
      start = i + 1;
    }
  }
  if (start < line.length) out.push({ start: offset + start, end: offset + line.length });
  return out;
}

export function splitPolicyPassages(text: string, versionId: PolicyVersionId): PolicyPassage[] {
  const source = String(text || '');
  if (!source.trim()) return [];
  const SegmenterCtor = (Intl as { Segmenter?: new (loc: string, opts: { granularity: 'sentence' }) => { segment(s: string): Iterable<{ index: number; segment: string }> } }).Segmenter;
  const segmenter = typeof SegmenterCtor === 'function' ? new SegmenterCtor('en', { granularity: 'sentence' }) : null;

  const passages: PolicyPassage[] = [];
  let cursor = 0;
  for (const rawLine of source.split('\n')) {
    const lineStart = cursor;
    cursor = lineStart + rawLine.length + 1;
    if (!rawLine.trim()) continue;
    const slices = segmenter
      ? Array.from(segmenter.segment(rawLine), (seg) => ({ start: lineStart + seg.index, end: lineStart + seg.index + seg.segment.length }))
      : splitLineFallback(rawLine, lineStart);
    for (const slice of slices) {
      let start = slice.start;
      let end = slice.end;
      while (start < end && /\s/.test(source[start] ?? '')) start += 1;
      while (end > start && /\s/.test(source[end - 1] ?? '')) end -= 1;
      if (end <= start) continue;
      const snippet = source.slice(start, end);
      if (snippet.length < 4) continue;
      passages.push({ id: `${versionId}:p${passages.length + 1}`, versionId, index: passages.length, text: snippet, start, end });
    }
  }
  return passages;
}

export function createLexicalPolicyScorer(): PolicyScorer {
  return {
    async score({ question, passages }) {
      const qTokens = Array.from(new Set(tokenizePolicyText(question)));
      const qType = detectQuestionType(question);
      const qFocusTerms = new Set(QUESTION_FOCUS_MAP[qType] ?? []);
      const subjectTokens = qTokens.filter((token) => !['deadlin', 'fee', 'allow', 'prohibit', 'day', 'hour', 'long'].includes(token));

      return passages.map((passage) => {
        const pSet = new Set(tokenizePolicyText(passage.text));
        if (qTokens.length === 0 || pSet.size === 0) return 0;
        let matched = 0;
        let subjectMatches = 0;
        for (const token of qTokens) if (pSet.has(token)) matched += 1;
        for (const token of subjectTokens) if (pSet.has(token)) subjectMatches += 1;
        if (subjectTokens.length > 0 && subjectMatches === 0) return 0;

        const signals = extractClaimSignals(passage.text);
        const lower = passage.text.toLowerCase();
        const coverage = matched / qTokens.length;
        let focusBonus = 0;
        for (const term of qFocusTerms) {
          if (lower.includes(term) || pSet.has(term)) {
            focusBonus = 0.2;
            break;
          }
        }
        const detailMultiplier = hasAnswerBearingDetail(qType, passage.text, signals) ? 1 : 0.35;
        return Math.round(Math.min(1, (coverage * 0.78 + focusBonus) * detailMultiplier) * 1000) / 1000;
      });
    },
  };
}

function compareVersionClaims(c1: PolicyCitation, c2: PolicyCitation, questionType: string) {
  const s1 = c1.signals;
  const s2 = c2.signals;
  if (s1.durations.length > 0 && s2.durations.length > 0) {
    const d1 = s1.durations[0]!;
    const d2 = s2.durations[0]!;
    if (d1.approxHours !== d2.approxHours || (d1.qualifier && d2.qualifier && d1.qualifier !== d2.qualifier)) {
      return { disagree: true as const, kind: 'duration', v1Summary: d1.canonical, v2Summary: d2.canonical };
    }
    return { disagree: false as const, value: d1.canonical };
  }
  if ((s1.durations.length > 0 && s2.timingPhrase) || (s2.durations.length > 0 && s1.timingPhrase)) {
    const left = s1.durations[0]?.canonical || s1.timingPhrase!;
    const right = s2.durations[0]?.canonical || s2.timingPhrase!;
    if (left !== right) return { disagree: true as const, kind: 'timing', v1Summary: left, v2Summary: right };
  }
  if (s1.timingPhrase && s2.timingPhrase && s1.timingPhrase !== s2.timingPhrase) {
    return { disagree: true as const, kind: 'timing', v1Summary: s1.timingPhrase, v2Summary: s2.timingPhrase };
  }
  if (s1.amounts.length > 0 && s2.amounts.length > 0 && s1.amounts[0]!.value !== s2.amounts[0]!.value) {
    return { disagree: true as const, kind: 'amount', v1Summary: s1.amounts[0]!.raw, v2Summary: s2.amounts[0]!.raw };
  }
  if ((s1.costFree && s2.amounts.some((a) => a.value > 0)) || (s2.costFree && s1.amounts.some((a) => a.value > 0))) {
    return {
      disagree: true as const,
      kind: 'fee',
      v1Summary: s1.costFree ? 'no fee' : s1.amounts[0]!.raw,
      v2Summary: s2.costFree ? 'no fee' : s2.amounts[0]!.raw,
    };
  }
  if (s1.percentages.length > 0 && s2.percentages.length > 0 && s1.percentages[0]!.value !== s2.percentages[0]!.value) {
    return { disagree: true as const, kind: 'percentage', v1Summary: s1.percentages[0]!.raw, v2Summary: s2.percentages[0]!.raw };
  }
  if ((s1.polarity === 'positive' && s2.polarity === 'negative') || (s1.polarity === 'negative' && s2.polarity === 'positive')) {
    return { disagree: true as const, kind: 'polarity', v1Summary: s1.polarity, v2Summary: s2.polarity };
  }
  if (questionType === 'fee' && s1.amounts.length > 0 && s2.amounts.length > 0) return { disagree: false as const, value: s1.amounts[0]!.raw };
  if (s1.timingPhrase && s1.timingPhrase === s2.timingPhrase) return { disagree: false as const, value: s1.timingPhrase };
  return { disagree: false as const, value: null };
}

async function selectTopPassage(
  text: string,
  versionId: PolicyVersionId,
  versionLabel: string,
  question: string,
  questionType: string,
  scorer: PolicyScorer,
  minScore: number,
): Promise<PolicyCitation | null> {
  const passages = splitPolicyPassages(text, versionId);
  if (passages.length === 0) return null;
  const rawScores = await scorer.score({ question, passages, versionId });
  const scored: PolicyCitation[] = passages.map((passage, idx) => ({
    ...passage,
    versionLabel,
    score: Number(rawScores[idx] ?? 0),
    signals: extractClaimSignals(passage.text),
  })).sort((a, b) => b.score - a.score || a.index - b.index);
  const candidate = scored[0] ?? null;
  if (!candidate || candidate.score < minScore || !hasAnswerBearingDetail(questionType, candidate.text, candidate.signals)) return null;
  return candidate;
}

export function buildPeerDisclosurePayload({
  peerLabel = 'Selected mesh peer',
  peerId = 'peer',
  question,
  v1Text = '',
  v2Text = '',
  citations = [],
  scope = 'passages',
}: {
  readonly peerLabel?: string;
  readonly peerId?: string;
  readonly question: string;
  readonly v1Text?: string;
  readonly v2Text?: string;
  readonly citations?: ReadonlyArray<PolicyCitation>;
  readonly scope?: 'passages' | 'full';
}): PeerDisclosurePayload {
  const lines = [`Question: ${String(question || '').trim()}`];
  if (scope === 'full') {
    lines.push('Version 1 (full text):', String(v1Text || ''), 'Version 2 (full text):', String(v2Text || ''));
  } else {
    lines.push('Cited passages:');
    if (citations.length === 0) lines.push('(none selected; only the question above will be sent)');
    else for (const cite of citations) lines.push(`[${cite.versionLabel}] ${cite.text}`);
  }
  const text = lines.join('\n');
  const byteLength = new TextEncoder().encode(text).byteLength;
  return {
    peerId,
    peerLabel,
    scope,
    byteLength,
    charLength: text.length,
    text,
    warning: `Review before sending: ${byteLength} bytes will be shared with ${peerLabel}.`,
  };
}

export function createPolicyComparisonEngine({ scorer = createLexicalPolicyScorer(), minScore = 0.42 }: { readonly scorer?: PolicyScorer; readonly minScore?: number } = {}) {
  return {
    async compare({
      v1Text,
      v2Text,
      question,
      v1Label = 'Version 1',
      v2Label = 'Version 2',
    }: {
      readonly v1Text: string;
      readonly v2Text: string;
      readonly question: string;
      readonly v1Label?: string;
      readonly v2Label?: string;
    }): Promise<PolicyComparisonResult> {
      const cleanQuestion = String(question || '').trim();
      if (!cleanQuestion) throw new Error('A question is required.');
      const startedAt = Date.now();
      const questionType = detectQuestionType(cleanQuestion);
      const [c1, c2] = await Promise.all([
        selectTopPassage(v1Text, 'v1', v1Label, cleanQuestion, questionType, scorer, minScore),
        selectTopPassage(v2Text, 'v2', v2Label, cleanQuestion, questionType, scorer, minScore),
      ]);
      const elapsedMs = Date.now() - startedAt;

      if (!c1 && !c2) {
        return {
          question: cleanQuestion,
          status: 'abstain',
          statusLabel: 'Not stated in either version',
          abstained: true,
          answer: 'Neither policy version states a supported answer to this question.',
          citations: [],
          disagreement: null,
          elapsedMs,
        };
      }
      if (c1 && !c2) {
        return {
          question: cleanQuestion,
          status: 'single_version',
          statusLabel: `Only ${v1Label} states this`,
          abstained: false,
          answer: `${v1Label} states: "${c1.text}" ${v2Label} does not state this.`,
          citations: [c1],
          disagreement: null,
          elapsedMs,
        };
      }
      if (!c1 && c2) {
        return {
          question: cleanQuestion,
          status: 'single_version',
          statusLabel: `Only ${v2Label} states this`,
          abstained: false,
          answer: `${v2Label} states: "${c2.text}" ${v1Label} does not state this.`,
          citations: [c2],
          disagreement: null,
          elapsedMs,
        };
      }
      const comparison = compareVersionClaims(c1!, c2!, questionType);
      if (comparison.disagree) {
        return {
          question: cleanQuestion,
          status: 'disagree',
          statusLabel: 'Versions disagree',
          abstained: false,
          answer: `${v1Label} (${comparison.v1Summary}) and ${v2Label} (${comparison.v2Summary}) disagree.`,
          citations: [c1!, c2!],
          disagreement: { kind: comparison.kind, v1Summary: comparison.v1Summary, v2Summary: comparison.v2Summary },
          elapsedMs,
        };
      }
      const agreedNote = comparison.value ? ` (${comparison.value})` : '';
      return {
        question: cleanQuestion,
        status: 'agree',
        statusLabel: 'Versions agree',
        abstained: false,
        answer: `Both ${v1Label} and ${v2Label} agree${agreedNote}: "${c1!.text}"`,
        citations: [c1!, c2!],
        disagreement: null,
        elapsedMs,
      };
    },
  };
}
