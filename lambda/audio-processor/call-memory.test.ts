import { applyCallMemory } from './index';
import { FraudAnalysisResult } from './bedrock-direct';

const result = (riskScore: number, threatLevel: FraudAnalysisResult['threatLevel']): FraudAnalysisResult => ({
  riskScore, threatLevel, fraudIndicators: [], reasoning: 'x', knowledgeBaseReferences: [],
  tokenUsage: { inputTokens: 0, outputTokens: 0 }, confidence: 0.9, evidence: 'sufficient',
});

describe('applyCallMemory', () => {
  it('keeps a warning when a scam call turns polite', () => {
    expect(applyCallMemory(result(0, 'SAFE'), 95)).toMatchObject({ riskScore: 34, threatLevel: 'CAUTION' });
  });
  it('leaves a call with no earlier danger alone', () => {
    expect(applyCallMemory(result(0, 'SAFE'), 60).threatLevel).toBe('SAFE');
  });
  it('does not change a rating that is still a warning', () => {
    expect(applyCallMemory(result(85, 'DANGER'), 95).riskScore).toBe(85);
  });
});
