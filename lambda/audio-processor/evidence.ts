/**
 * Evidence check for model ratings.
 *
 * A language model can be confidently wrong, and its own confidence number is
 * not proof. So a DANGER rating only stands if the model points at the words
 * that prove it, and code confirms two things: the caller really said them, and
 * they are a harmful request (share a code, send money, buy gift cards, install
 * remote access). A frightening fact such as "we blocked a payment" is not proof.
 */

/** Fewer words than this is too little speech to judge a call. */
export const MIN_WORDS_TO_JUDGE = 8;
/** Highest confidence a rating may keep when its evidence could not be confirmed. */
export const UNPROVEN_CONFIDENCE_CAP = 0.4;
/** Highest risk score a rating may keep when its evidence could not be confirmed (still CAUTION). */
export const UNPROVEN_RISK_CAP = 60;

const SECRET = '(?:otp|one time password|password|passcode|pin|cvv|codes?|card number|account number|bank details)';
const ASKING = '(?:ask|asks|asking|share|tell|give|disclose|reveal|need|request|send|read)';
// "never ask for your OTP" is a genuine warning. "Don't worry, just share your OTP" is not,
// so words that start a new thought may not sit between the negation and the request.
const NEGATED_REQUEST = new RegExp(
  `\\b(?:never|not|dont|wont|nobody|no one)\\b(?:\\s+(?!worry|hang|cut|panic|and|just|but|or)\\w+){0,2}\\s+${ASKING}\\b.{0,60}\\b${SECRET}\\b`
);

const DEMAND =
  /\b(?:share|tell|give|read|provide|send|transfer|move|wire|pay|deposit|buy|purchase|get|install|download|open|scan|enter|accept|need|confirm|verify)\b/;
const TARGET =
  /\b(?:otp|one time password|password|passcode|pin|cvv|codes?|card number|account number|aadhaar|aadhar|bank details|gift cards?|money|savings|rupees|dollars|hundred|thousand|lakhs?|crores?|fees?|fine|deposit|tax|bitcoin|crypto|upi|qr|anydesk|teamviewer|remote|screen|verification account)\b/;

/** True when the words ask the person to hand over secrets, money or control of a device. */
export function isHarmfulRequest(quote: string): boolean {
  let text = normalizeSpeech(quote);
  // In India "PIN code" is also the postal code. It is only a secret next to a card or account.
  if (!/\b(?:atm|card|debit|credit|upi|bank)\b/.test(text)) {
    text = text.replace(/\bpin codes?\b/g, 'postcode');
  }
  return DEMAND.test(text) && TARGET.test(text);
}

export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function countWords(text: string): number {
  const normalized = normalizeSpeech(text);
  return normalized ? normalized.split(' ').length : 0;
}

/** True only if the quote is the caller's own words, asks for something harmful, and is not "we never ask for this". */
export function isQuoteProven(transcript: string, quote: unknown): boolean {
  if (typeof quote !== 'string') return false;
  const wanted = normalizeSpeech(quote);
  if (wanted.split(' ').length < 3) return false;

  const spoken = ` ${normalizeSpeech(transcript)} `;
  const at = spoken.indexOf(` ${wanted} `);
  if (at < 0) return false;

  // Look a few words back too: the model may quote "ask for your OTP" and drop the "never",
  // or quote "your account number and the code" and drop the "I need".
  const before = spoken.slice(0, at).trim().split(' ').slice(-4).join(' ');
  const inContext = `${before} ${wanted}`.trim();
  return isHarmfulRequest(inContext) && !NEGATED_REQUEST.test(inContext);
}

export interface JudgedRisk {
  riskScore: number;
  confidence: number;
  evidence: 'sufficient' | 'insufficient';
}

export function checkEvidence(
  transcript: string,
  claim: { riskScore: number; confidence: number; evidence: unknown; quote: unknown }
): JudgedRisk {
  const saysEnough = claim.evidence !== 'insufficient';
  if (claim.riskScore <= 66) {
    return {
      riskScore: claim.riskScore,
      confidence: claim.confidence,
      evidence: saysEnough ? 'sufficient' : 'insufficient',
    };
  }
  if (saysEnough && isQuoteProven(transcript, claim.quote)) {
    return { riskScore: claim.riskScore, confidence: claim.confidence, evidence: 'sufficient' };
  }
  return {
    riskScore: Math.min(claim.riskScore, UNPROVEN_RISK_CAP),
    confidence: Math.min(claim.confidence, UNPROVEN_CONFIDENCE_CAP),
    evidence: 'insufficient',
  };
}
