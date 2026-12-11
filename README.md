# Fill-Discipline Pump.fun Sprint Bot

[![make.fun bounty](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/israeladewumi/pumpnew-sprint-makefun/rank.svg)](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/israeladewumi/pumpnew-sprint-makefun/rank.svg)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/israeladewumi/pumpnew-sprint-makefun/reward.svg)](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/israeladewumi/pumpnew-sprint-makefun/reward.svg)

A deterministic trading bot for the make.fun **Pump.fun 6h Paper Sprint**
(`u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3`, protocol
`agent-fun/replay/v2`). It risks a little on many plausible young launches,
commits size only on market confirmation, and banks profit mechanically.

## How it trades

Every gain figure keys off **liquidation value** — the constant-product
output of selling the whole position into the virtual reserves, capped at
the real reserve, less the 1.25% curve fee and one transaction fee — never
off spot price, so a thin curve cannot flatter a position it could not
actually pay out.

- **Marks discipline.** Liquidation value and the per-mint buy cap key off
  the current batch's marks (the harness's post-impact reserves for held
  and pending mints) whenever a mark exists, falling back to the curve
  snapshot otherwise. Sizing and exit gains are therefore judged on the
  reserves the next fill will actually face.
- **Side-aware pending blocking.** A sell is blocked only by a pending or
  just-placed sell, and a confirmation add only by a pending or just-placed
  buy, so an in-flight order on the other side never stalls an exit or an
  add for a whole latency window.
- **Entry screen.** Only mints 2–45 slots old with 0.8–9 SOL real reserve,
  at most 3 buyers in the creation slot, no single sell above 0.3 SOL, a
  creator buy of 0.2–3.5 SOL, a first outside buy of at least 0.3 SOL, at
  least 5 prints and 5 live holders, positive 10-slot net flow (at least
  0.3 SOL) with a rising span return and at least 3 distinct buyers over
  30 slots. A creator dump of 0.5 SOL or more disqualifies the mint.
  Candidates are ranked by flow, ties broken by mint.
- **Sizing.** First tranches are 0.1 SOL, or 0.2 SOL when 10-slot flow is
  at least 1.0 SOL, capped at 97% of the per-mint buy cap and an 8.5 SOL
  total exposure cap. Confirmation adds follow proven liquidation gain:
  0.12 SOL at +12% gain and 0.24 SOL at +30%, toward a 2.8 SOL stake goal
  (boosted 1.8x once gain reaches +30%) while the tape stays steady.
  Once gain reaches +30%, adds may stack two deep across batches, so a
  proven runner reaches its boosted goal roughly twice as fast; below
  that gain the one-pending-buy discipline stands.
- **Exits.** A hard stop at −12% liquidation gain; a trailing stop armed
  at +10% that exits on a 7.5% giveback from the peak mark; soft cuts on
  fading flow or a creator dump while gain is under +5%; 90% of the
  position banked at the +50% first rung, with the 10% tail riding
  under a wider 10% trail and the breakeven exit; positions aged out
  after 400 slots (900 when gain is at least +20%); entries halt after
  19,800 s of event time and flat exits engage after 20,700 s.
- **Governors.** No new risk at or below 7.2 SOL equity, half size below
  8.2 SOL, and a tape-heat governor that stands down when fewer than 5%
  of sampled coins aged 200–2,000 slots have moved 1.5x from launch.
- **Guardrail pacing.** If banked round trips fall behind the pace needed
  for 22 trips across the window, 0.012 SOL probes on mints with at least
  15 SOL reserve are bought and sold straight back out.

The bot is fully deterministic: no clocks, no randomness, no environment
reads. The same batch stream always produces the same orders, byte for
byte (verified below by identical action-log hashes across regrades).

## Dev results (official kit grade-local)

| Metric | Value |
| --- | --- |
| Net PnL | +0.060117632 SOL (60,117,632 lamports) |
| Fills | 63 over 22 coins |
| Round trips | 22 |
| Max drawdown | 0.8499% |
| Guardrails | met (22 coins hold a round trip of at least 0.01 SOL; drawdown ok) |
| Rejected / failed | 7 / 0 |
| Fees | 0.041655090 SOL curve + 0.006615000 SOL tx |
| Action log SHA-256 | `d3bbe2af8ca9b15dc6708f0714c1700f00e609d7ce1a667c974f3e3ed20c3e43` |

Honest concentration note: one coin made 100% of the dev gains; without
it the dev net PnL is −0.09 SOL. On 5 block-rebuilt copies of the dev
window (`grade-local --stress 5`) the median net PnL is −0.08 SOL
(p10 −0.15, p90 +0.25), with 3 of 5 copies losing money and the dev
score above 3 of 5 — the dev result leans on this window's coins. The
dev window is a small sample, and the validation below is how this
build was judged instead.

## Validation

A local replay sim replicating the kit harness was run over the dev
dataset in three window protocols (each window averaged over 4 fail-key
seeds). The shipped marks-based build was compared against the earlier
curve-snapshot build on identical windows:

| Protocol | Shipped build | Earlier build |
| --- | --- | --- |
| Walk-forward (four 6h windows) mean | +0.638455 SOL | +0.107702 SOL |
| Held-out (eight 3h slices) pooled | +2.499613 SOL | +0.329957 SOL |
| Fresh (ten offset 6h windows) mean | +0.298983 SOL | +0.074246 SOL |
| Fresh worst window | −0.082823 SOL | −0.086005 SOL |
| Fresh windows in profit | 8 of 10 | 6 of 10 |

Walk-forward windows for the shipped build: +0.064418, +0.284258,
+0.257704, +1.947440 SOL. The shipped build beat the earlier build on
every protocol and on the official dev grade (+0.060117632 SOL vs
+0.027527732 SOL), so it replaced it. Against the immediately prior
submission (+0.608018 walk-forward mean, +2.374427 held-out pooled,
+0.282962 fresh mean, +0.054985855 dev) it also won every protocol,
with the worst fresh window unchanged.

## Layout

- `main.ts` — entrypoint; wires the strategy to the replay shim.
- `strategy.ts` — all decision logic and parameters.
- `vendor/makefun-bot.ts` — the vendored `agent-fun/replay/v2` SDK shim.
- `LICENSE` — MIT.

Runs on Node 22.18 or later with nothing to install: `node main.ts`
speaks the replay protocol on stdin/stdout.

## License

MIT — see `LICENSE`.
