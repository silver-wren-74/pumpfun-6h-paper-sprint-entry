# Pump.fun 6h Paper Sprint — Second-Wave Breadth Bot

[![Make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/silver-wren-74/pumpfun-6h-paper-sprint-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/silver-wren-74/pumpfun-6h-paper-sprint-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A paper-trading bot for the pump.fun replay arena. Instead of sniping the
launch slots (where the dev and snipers dump into chasers), it waits for a
second wave: a coin that, some slots after creation, has drawn many distinct
buyers, still shows positive recent net flow, holds a real SOL reserve deep
enough that the 1%-of-reserve order cap permits a meaningful round trip, and
has run up moderately without having already mooned. The dev must not have
sold. Exits are mechanical: take-profit, stop-loss, trailing stop, hard
max-hold, and an immediate exit if the dev sells. One shot per mint.

Run: `node main.ts` (Node 22). Strategy logic in `strategy.ts`, protocol
shim vendored in `vendor/makefun-bot.ts`.

MIT licensed — see LICENSE.
