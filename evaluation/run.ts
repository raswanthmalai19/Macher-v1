/**
 * Rate the labelled calls with the real model and print what the app would do.
 *
 *   npx ts-node -T evaluation/run.ts final2 3
 *
 * Needs AWS credentials with access to the model, and `npm ci` in lambda/audio-processor.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { analyzeTranscriptWithClaude } from '../lambda/audio-processor/bedrock-direct';

const [split = 'dev', repeats = '1'] = process.argv.slice(2);
const print = console.log;
console.log = () => undefined; // the service logs one line per model call

type Rating = Awaited<ReturnType<typeof analyzeTranscriptWithClaude>>;

// Same rules as ActionPolicy.decide in the Android app.
function action(r: Rating): string {
  if (r.evidence === 'insufficient') return 'none (too little evidence)';
  if (r.evidence === 'unproven') return 'care';
  const confidence = r.confidence ?? 0;
  if (r.threatLevel === 'DANGER' && confidence >= 0.7) return 'WARN';
  return r.threatLevel !== 'SAFE' && confidence >= 0.5 ? 'care' : 'none';
}

async function main() {
  const { calls } = JSON.parse(readFileSync(join(__dirname, 'calls.json'), 'utf8'));
  const tally: Record<string, Record<string, number>> = {};
  for (const call of calls.filter((c: any) => c.split === split)) {
    const ratings = await Promise.all(
      Array.from({ length: Number(repeats) }, () => analyzeTranscriptWithClaude(call.text, call.id))
    );
    const actions = ratings.map(action);
    actions.forEach(a => {
      const row = (tally[call.label] ??= {});
      row[a] = (row[a] ?? 0) + 1;
    });
    print(call.label.padEnd(8), call.id.padEnd(18), actions.join(' | '));
  }
  print(tally);
}

main();
