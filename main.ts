// Pump.fun 6h Paper Sprint entry: second-wave breadth trading bot.
//
// The grader runs `node /bot/main.ts`. The vendored SDK shim speaks the
// replay protocol: it reads the hello message (capital, caps, latency,
// fees), then one batch of chain events per slot, and writes back the
// orders this strategy decides for that slot. Strategy logic lives in
// strategy.ts; this file only wires it to the protocol.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
