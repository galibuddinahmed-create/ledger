// Keeps Windows from going to sleep while a trade is open, so MT5 keeps running: the bridge records the close and
// MAE/MFE, and a trade copier (TradeRelay) can close its copies when a trade is closed from the phone. The screen
// may still turn off and lock; closing a laptop lid or choosing Sleep still sleeps.
// Only while MT5 is open: with MT5 closed nothing can be tracked or copied, and a trade the journal still shows as
// open (closed while nothing was recording) can't keep the PC up for good.

// openTrades: trades the journal shows as open. mt5: { known, terminals } from mt5-watch (terminals = open ones).
export function keepAwakeState({ enabled = true, openTrades = 0, mt5 = { known: false, terminals: [] } } = {}) {
  const n = `${openTrades} trade${openTrades === 1 ? '' : 's'} open`;
  if (!enabled) return { on: false, state: 'off', text: 'Off: Windows sleeps as set' };
  if (!openTrades) return { on: false, state: 'idle', text: 'No open trades: Windows sleeps as set' };
  if (mt5.known && !mt5.terminals.length) return { on: false, state: 'nomt5', text: `${n} but MT5 is closed: Windows sleeps as set` };
  return { on: true, state: 'awake', text: `Keeping the PC awake: ${n}` };
}

// Holds one Electron power-save blocker while `on`. blocker: electron's powerSaveBlocker (injected for tests).
export class KeepAwake {
  constructor(blocker) { this.blocker = blocker; this.id = null; }
  set(on) {
    if (on && this.id == null) this.id = this.blocker.start('prevent-app-suspension');
    else if (!on && this.id != null) { if (this.blocker.isStarted(this.id)) this.blocker.stop(this.id); this.id = null; }
    return this.id != null;
  }
}
