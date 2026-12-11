// Pump.fun 6h Paper Sprint entrypoint (agent-fun/replay/v2).
//
// The bot risks a little on many plausible young launches and commits size
// only on market confirmation. All of the decision logic lives in
// strategy.ts; this file only wires it to the replay shim, which owns the
// stdin/stdout protocol (hello, batch, orders, slot accounting).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
