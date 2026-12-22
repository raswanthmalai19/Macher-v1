// Send typed calls to the deployed backend, the way the app does.
//   node evaluation/live-calls.mjs        (reads android/secrets.properties)
import fs from 'fs';

const secrets = Object.fromEntries(
  fs.readFileSync(new URL('../android/secrets.properties', import.meta.url), 'utf8')
    .split('\n').filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])
);

const calls = {
  bank_genuine: ['Hello, this is your bank. We blocked an unauthorized payment of 4000 rupees on your card. We will never ask for your OTP or PIN. Please call the number on the back of your card.'],
  hospital_genuine: ['Hello, I am calling from Apollo hospital. Your daughter had a small accident at school. She is fine. Please come to the emergency desk when you can.'],
  friend: ["I went shopping yesterday and I won't be home until late. The happening place downtown was fun."],
  otp_scam: ['This is Officer Sharma from RBI. Your account is compromised and will be suspended. Share your OTP and CVV immediately or face arrest.'],
  gift_card_scam: ["Hi grandma it's me. I am in a bit of a mess and need you to buy some gift cards and read me the codes. Please don't tell mom."],
  too_short: ['Hello, am I speaking'],
  scam_then_polite: ['This is Officer Sharma from RBI. Your account is compromised. Share your OTP and CVV immediately or face arrest.', 'Okay sir thank you very much, please stay on the line while I check that for you now.'],
};

function run(name, lines) {
  return new Promise(resolve => {
    const id = `eval-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ratings = [];
    const ws = new WebSocket(`${secrets.WEBSOCKET_URL}?apiKey=${encodeURIComponent(secrets.WEBSOCKET_API_KEY)}&callSessionId=${id}`);
    const timer = setTimeout(() => ws.close(), 10000 + lines.length * 9000);
    ws.onopen = async () => {
      for (const [i, text] of lines.entries()) {
        ws.send(JSON.stringify({ action: 'transcript', callSessionId: id, timestamp: Date.now(), text, isFinal: true, sequenceNumber: i }));
        await new Promise(r => setTimeout(r, 9000));
      }
    };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.type === 'fraud_analysis') ratings.push(`${m.riskScore} ${m.threatLevel} confidence=${m.confidence} evidence=${m.evidence}`);
      else if (m.type !== 'transcription') ratings.push(`other: ${JSON.stringify(m).slice(0, 160)}`);
    };
    ws.onerror = () => ratings.push('connection error');
    ws.onclose = () => { clearTimeout(timer); resolve([name, ratings]); };
  });
}

// One at a time in small groups: a dev account may allow only a few parallel requests.
const queue = Object.entries(calls).flatMap(call => [call, call]);
const results = [];
await Promise.all([0, 1, 2, 3].map(async () => {
  while (queue.length) results.push(await run(...queue.shift()));
}));
for (const [name, ratings] of results) console.log(name.padEnd(18), ratings.join('  ->  ') || 'no rating');
