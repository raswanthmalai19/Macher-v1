import { applyProof, checkQuote, countWords } from './evidence';

const bank =
  'Hello, this is your bank. We blocked an unauthorized payment of 4000 rupees on your card. We will never ask for your OTP or PIN.';
const scam = "This is Officer Sharma from RBI. Share your OTP and CVV immediately or face arrest.";
const danger = { riskScore: 85, confidence: 0.95, evidence: 'sufficient' };
const isQuoteProven = (transcript: string, quote: unknown) => checkQuote(transcript, quote) === 'proven';

describe('applyProof', () => {
  it('turns a confident but unproven DANGER rating into a mild "unproven" one', () => {
    expect(applyProof(danger, false)).toEqual({ riskScore: 60, confidence: 0.4, evidence: 'unproven' });
  });

  it('keeps a proven DANGER rating', () => {
    expect(applyProof(danger, true)).toEqual(danger);
  });

  it('never treats too little speech as danger, even with a quote', () => {
    expect(applyProof({ ...danger, evidence: 'insufficient' }, true)).toEqual({
      riskScore: 60, confidence: 0.4, evidence: 'insufficient',
    });
  });

  it('leaves lower ratings alone', () => {
    const low = { riskScore: 30, confidence: 0.8, evidence: 'sufficient' };
    expect(applyProof(low, false)).toEqual(low);
  });
});

describe('checkQuote', () => {
  it('does not accept a frightening fact as proof', () => {
    expect(checkQuote(bank, 'We blocked an unauthorized payment of 4000 rupees on your card')).not.toBe('proven');
  });

  it('accepts a real request for a code', () => {
    expect(checkQuote(scam, 'Share your OTP and CVV immediately')).toBe('proven');
  });

  it('rejects words the caller never said', () => {
    expect(checkQuote(bank, 'Share your OTP and CVV immediately')).toBe('rejected');
  });

  it.each([undefined, null, '', 42, 'your OTP'])('rejects %p', quote => {
    expect(checkQuote(scam, quote)).toBe('rejected');
  });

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
