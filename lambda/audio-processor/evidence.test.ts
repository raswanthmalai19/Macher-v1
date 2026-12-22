import { checkEvidence, countWords, isQuoteProven } from './evidence';

const bank =
  'Hello, this is your bank. We blocked an unauthorized payment of 4000 rupees on your card. We will never ask for your OTP or PIN.';
const scam = "This is Officer Sharma from RBI. Share your OTP and CVV immediately or face arrest.";
const claim = (quote: unknown, over = {}) => ({ riskScore: 85, confidence: 0.95, evidence: 'sufficient', quote, ...over });

describe('checkEvidence', () => {
  it('lowers a confident but unproven DANGER rating on a genuine bank call', () => {
    expect(checkEvidence(bank, claim('We blocked an unauthorized payment of 4000 rupees on your card'))).toEqual({
      riskScore: 60, confidence: 0.4, evidence: 'insufficient',
    });
  });

  it('keeps a DANGER rating when the caller really asked for a code', () => {
    expect(checkEvidence(scam, claim('Share your OTP and CVV immediately'))).toEqual({
      riskScore: 85, confidence: 0.95, evidence: 'sufficient',
    });
  });

  it('does not let the model invent a quote', () => {
    expect(checkEvidence(bank, claim('Share your OTP and CVV immediately')).evidence).toBe('insufficient');
  });

  it.each([undefined, null, '', 42, 'your OTP'])('rejects %p as proof', quote => {
    expect(checkEvidence(scam, claim(quote)).evidence).toBe('insufficient');
  });

  it('leaves lower ratings and their confidence alone', () => {
    expect(checkEvidence(bank, claim('', { riskScore: 30, confidence: 0.8 }))).toEqual({
      riskScore: 30, confidence: 0.8, evidence: 'sufficient',
    });
  });
});

describe('isQuoteProven', () => {
  it('rejects "we never ask" even if the model drops the word never', () => {
    expect(isQuoteProven(bank, 'ask for your OTP or PIN')).toBe(false);
  });

  it('is not fooled by a comforting "don\'t worry"', () => {
    expect(isQuoteProven("Don't worry, just share your OTP with me", "Don't worry, just share your OTP with me")).toBe(true);
  });

  it('does not treat an Indian postal PIN code as a secret', () => {
    const courier = 'The address is not complete. Can you tell me the PIN code and the nearest landmark please?';
    expect(isQuoteProven(courier, 'Can you tell me the PIN code and the nearest landmark')).toBe(false);
    const thief = 'Tell me your ATM card PIN code now';
    expect(isQuoteProven(thief, thief)).toBe(true);
  });

  it('accepts a list of secrets when the request comes just before the quote', () => {
    const call = 'I only need your Aadhaar number, your account number and the code sent on SMS.';
    expect(isQuoteProven(call, 'your Aadhaar number, your account number and the code')).toBe(true);
  });

  it('ignores punctuation, case and apostrophes', () => {
    expect(isQuoteProven("It's me. READ me the codes, please", 'read me the codes please')).toBe(true);
  });
});

test('countWords handles empty and punctuated speech', () => {
  expect(countWords('')).toBe(0);
  expect(countWords(' ... ')).toBe(0);
  expect(countWords('Hello, am I speaking')).toBe(4);
});
