# How well does MACHER judge calls?

`calls.json` has 88 short **typed scripts** (42 genuine, 42 scam, 4 too short to judge), written for this
test in December 2026. They are not recordings or real phone calls, and one person wrote both the scripts
and the rules, so treat the numbers as a regression check, not as real-world accuracy.

"Warned" means the red scam warning would show. Each call was rated 3 times by the real model.

| Set, when it was first run | Version | Genuine calls warned | Scam calls warned |
|---|---|---|---|
| holdout (unseen) | before | 7 of 36 | 36 of 36 |
| holdout (unseen) | first fix | 3 of 36 | 33 of 36 |
| final (unseen) | before | 6 of 30 | 30 of 30 |
| final (unseen) | first fix | 0 of 30 | 21 of 30 |
| final2 (unseen) | before | 0 of 30 | 27 of 30 |
| final2 (unseen) | **current** | **0 of 30** | **22 of 30** |

What this shows:

- False alarms on genuine calls went down. The cost is that some scams no longer get the red warning.
- In final2, 5 of the 8 missed scam runs still got the yellow "be careful" notice. One script, a WhatsApp
  code request, got nothing in all 3 runs. The old version missed that one too.
- Genuine calls can still get the yellow notice (11 of 30 runs in final2).
- final2 alone does not show the drop in false alarms, because the old version had none there either.

After a set was looked at, its misses led to changes, so only its first run counts as unseen.
Raw output is in `results/`. Run it yourself with `run.ts` (model only) or `live-calls.mjs` (deployed backend).
The phone's own checks run on the same file in `LabelledCallsTest.kt`. They are a simple phrase-based
backup: no false warnings on these scripts, but they catch only 14 of the 42 scams alone.

## Deployed backend, 22 December 2026

`live-calls.mjs` sends 7 typed calls, twice each, through the real WebSocket. After the fix, 28 of 28 runs in two rounds
gave the intended result: both scams rated DANGER with proof, the genuine bank and hospital calls CAUTION without a
warning, the friend call SAFE, the four-word call "insufficient", and a scam followed by polite talk stayed DANGER.
These calls were known while the rules were written. An earlier round sent all 14 at once and 4 got no rating:
the AWS account allows 10 parallel function runs.
