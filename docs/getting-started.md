# Getting started with Ledger

## 1. Install the app

Double-click **Ledger Setup 1.4.1.exe**. The installer isn't code-signed, so Windows may show
"Windows protected your PC". Click **More info** → **Run anyway**.

Ledger starts with Windows and stays in the system tray (bottom-right, near the clock). Closing the window
keeps it running so it can catch trades. To quit fully, right-click the tray icon → **Quit**. While you have a trade
open and MT5 is running, Ledger stops Windows going to sleep (the screen still turns off), so nothing is missed if you
manage the trade from your phone. Switch it off in **Settings → App**.

Your journal is saved in its data folder (database plus screenshots). You can change the folder in **Settings → App**.
Ledger also keeps a **copy of the journal every day** in the data folder's `backups` folder (the last 14 days and one a
month for a year), plus one before a new version of Ledger first opens it. If the journal is ever damaged, Ledger offers
to put back the newest copy when it starts. Those copies hold the database only; **Back up now** saves everything,
screenshots included, as one `.zip` file, ideally somewhere off this PC. **Restore…** puts a backup `.zip` back, after
first saving your current journal as a `.zip` in the `backups` folder, so any restore can be undone.

If something goes wrong, **Settings → App → Log file** opens the folder with Ledger's log: what it did and any errors.
A screen that hits a bug shows the problem in its place (with *Try again*) instead of going blank.

## 2. Connect MT5

1. In Ledger, open **Settings → MT5 connection** and click **Install into all**. This copies the bridge
   into every MT5 terminal on this PC.
2. Once in each MT5 terminal you trade from: open the **Navigator** (Ctrl+N), right-click **Services** →
   **Refresh**, then right-click **LedgerBridge** → **Add service** → OK.
3. Within 30 seconds the terminal shows as recording in Ledger (green dot, bottom-left).

That's all. The bridge is an MT5 *service*: it runs in the background with no chart, so closing charts,
switching profiles or applying templates can't remove it, and MT5 starts it again by itself every time it
opens. It only reads: it never opens, changes or closes trades, and it works whether Algo Trading is on or off.

If MT5 or Ledger is closed for a while, nothing is lost. Events wait in the shared folder and are imported when
both are running again. When MT5 starts, the bridge also reports trades that opened and closed while it was
closed (for example a pending order that filled and hit its stop).

If an MT5 terminal is open but its bridge isn't reporting (the service was stopped or never added), Ledger shows
a Windows notification and the bottom-left status turns red. In that MT5: Navigator → Services → right-click
LedgerBridge → Start.

## 3. Every trade

- **When a trade opens:** a prompt appears. If Ledger is in the background, a Windows notification appears
  instead; click it to open the prompt. Click your confirmations and setup, check the timeframe, click your
  confidence (1 = low, 10 = high), paste a screenshot (Ctrl+V), and press **Ctrl+Enter** to save. If the same idea opens on several accounts within
  5 minutes, one prompt covers all of them.
- **Timeframe from QuickLot:** if the order comment names a timeframe (e.g. "h4" or "m20", as QuickLot writes
  it), Ledger selects it for you and the prompt says "from order comment". Without one, it guesses from the
  charts you have open. You can always click a different timeframe.
- **Warnings** appear in the prompt if the trade takes you over N open trades, over your risk budget, or
  above the recommended risk per trade.
- **When it closes:** flag any broken rules and add exit notes (optional).
- Skipped a prompt? Click **Later**. The trade is flagged in **Trade review & diary** (the gold number in the
  sidebar) so you can finish it whenever you like.

## Reviewing a day

Open **Trade review & diary**. Click a day in the calendar to see that day's trades and its diary side by side.
Click **Review these trades** (or any trade): the screenshot sits beside the details, and **Next ▶ / ◀ Previous**
(or the ← → keys) move through the day's trades one by one. Esc goes back to the day. A trade placed on several
accounts appears once, with a tab per account. Write the day's diary in the day view, or in the folded *Diary*
section at the bottom of a trade; unsaved notes are saved when you move to another day.

## Scanner alerts you didn't take

With a scanner's *Alert log* on (SmaEngulfScanner, BandReversalScanner), every alert it sends lands in **Rejected
trades** within about a second, labelled with the scanner it came from ("SMA engulf" or "Band reversal"). An alert
counts as taken when you open a trade on that pair and direction close to it; the rest are rejected. When an alert's
30 minutes pass with no trade, Ledger asks why: pick a reason, add a note or paste a screenshot (Ctrl+V), or click
**Later** (the gold number beside Rejected trades counts the ones still without a reason). Edit the reasons in
Settings → Reject reasons; "Missed (not at the screen)" is kept apart. The MT5 bridge (2.2 or later) works out what
each alert would have made with your stop just past the alert candle, so the page can answer whether your rejections
save or cost R. Each day in Trade review & diary shows that day's alerts too. With both scanners in the journal, the
switch at the top of Rejected trades shows one scanner or both: they are two methods, so judge each one's rejections
on its own. **Settings → Scanner alerts** turns each scanner on or off; while one is off, Ledger ignores its alerts.

Each scanner (SmaEngulfScanner 1.21 or later, BandReversalScanner 1.02 or later) and Ledger check on each other every
10 seconds. The scanner's info line in MT5 says *Ledger OK*; Ledger's sidebar says *SMA engulf · live* or *Band
reversal · live*. If either turns red, hover over it for what to do. Usually
it's **close and reopen MT5**: MT5 only loads a new version of the scanner or the bridge when it starts.

## 4. Past trades

**Import history:** in MT5, open **Toolbox → History**, right-click → **Report → HTML**, then drop the file
onto Ledger's Import screen. Do this once per account. Re-importing is safe; duplicates are skipped, and trades
Ledger still shows as open but the report shows closed are closed.

## 5. Set up your lists

In **Settings**, edit your confirmation tags, setup tags and rules. Set N (max trades open at once per account)
and the test size. The defaults come from your mockup and are placeholders.

If you size an account differently on purpose (say a prop account at $125 a trade and a personal one at 0.5%), set
each account's **planned risk per trade** in **Settings → Accounts**, as a % or a $ amount, from the day it started. Ledger then checks each trade's
risk against that account's plan instead of the recommendation. A later change applies from its own day on. R is still
measured from each trade's stop.

**Flipping an account** (growing a small one into a large one): choose **Flip plan** there instead of % or $. Add
bands, each from a balance with its own risk per trade, a $ amount or a % (for example: from $0 risk $100, from $2,000
risk 4%, from $10,000 risk 2%), then the start balance and the target, and click **Set flip plan**. Each trade is then
checked against the band its balance was in when it opened; after a drawdown below a level, the band under it applies
again. **Accounts** shows the flip's progress, the band you're in, the next switch, and the odds of reaching the target
worked out from your own results.

When you stop using an account (a challenge that ended, an account you closed), click **Archive** beside it in
**Settings → Accounts**. It leaves the account lists and the Account filter; its trades stay in the journal and still
count in your statistics, since leaving out the accounts that went badly would flatter your results. To leave them out
anyway, turn off **Count archived accounts in the statistics** under *Archived accounts*. **Restore** brings an account
back, and a new trade on it brings it back by itself.

## Where things are

| Screen | Answers |
|---|---|
| Overview | Core stats, open trades, consistency across accounts and markets |
| 1 Do I have an edge? | Verdict, expectancy with its 95% range, trades needed, slices, rolling expectancy |
| 2 Using it efficiently? | Kelly range, risk per trade (from all your trades, or from a date you pick, e.g. after a learning period), growth vs drawdown, live and historical exposure |
| 3 How is my execution? | Exit efficiency, heat, given-back trades, manual exits vs holding, slippage and costs, rule breaks |
| 4 Is my curve normal? | Recent results vs expected range, drawdown and streak tests, Monte Carlo |
| Trade review & diary | Calendar, each day's trades, scanner alerts and diary; one trade at a time with its screenshot beside the details |
| Rejected trades | Every SmaEngulfScanner and BandReversalScanner alert as taken or rejected (live), your reasons and screenshots, and whether your rejections save or cost R, per scanner or both |
| Accounts | Dollar P/L and balance per account (archived ones under *Show archived accounts*) |
| Returns & compounding | Growth per week, month and year at a risk per trade, a one-year projection, your actual returns |
| Risk of ruin & drawdown | In plain words: how likely you are to hit your ruin line, how deep drops get, and what changes if you risk more or less |
| Compare sessions & times | Your results side by side by session, time of day or day of week, and any two head to head |
| Trading costs | What commission, swap, fees and the spread cost on each account, and how much of your gross profit they take |
| Pattern scan | Expectancy by time of day, day of week and confirmation combinations (verification only) |
| Confidence & fundamentals | Do high-confidence or fundamentally aligned trades earn more? Heart rate and HRV vs results |
| Ask AI | Questions and weekly/monthly reviews answered from the journal's statistics |

**The filter bar** at the top of the analysis pages has two rows. *Filter* narrows by account, market, instrument,
setup, confirmation and timeframe. *When* narrows by time: *Time of day* (sessions such as London, or hours such as
09:00 to 13:00 on your clock), *Dates* (this week, last month and so on, or your own From and To), and *All trades /
Last 50 / Last 100* for just your most recent trades. Every page then shows only those trades. *Clear all* resets it.

## 6. AI analysis (optional)

Both options are read-only: the AI can look things up but never changes trades or settings. Set them up in
**Settings → AI analysis**.

- **Claude desktop connector:** switch it on, then quit and reopen the Claude desktop app. Ledger then appears
  as a connector, and you can ask in a normal Claude chat, for example "How has my expectancy on H4 entries
  changed over the last 100 trades?". This uses your existing Claude plan, with no extra cost.
- **Ask AI panel inside Ledger:** paste your own Anthropic (or OpenAI) API key. Keys are stored encrypted on this
  PC and never go into backups. Usage is billed by the provider; each answer shows its estimated cost.
- **What's sent:** statistics and trade records are always sent when you ask. Notes and screenshots are only
  sent if you tick them.

## 7. Deeper analysis (once you have a few hundred trades)

- **Pattern scan** checks whether the method behaves the same at every time of day, day of week and confirmation
  combination. It is not a hunt for new edges. With many slices tested at once, a few will look different by
  chance, so Ledger uses stricter adjusted ranges. A slice is only marked "better/worse than the rest" when it
  passes that stricter test. Expect "insufficient data" on most slices until you have a few hundred context-rich trades.
- **Compare sessions & times** puts your results side by side by session, time of day or day of week. A group is
  only called better or worse than the rest when the difference holds up after allowing for every group being
  compared at once; groups with fewer than 30 trades are greyed. *Head to head* compares any two, with both equity
  curves. Combine it with the filter bar, e.g. *Last 100* to compare only your recent trades by session.
- **Trading costs** shows, for each account, how much commission, swap and fees took out of the gross result (in
  money, and as a share of the gross profit), and what each trade pays in R, so accounts of different sizes compare
  fairly. The spread is already inside gross P/L, so it is shown separately as an estimate. *Same ideas on two
  accounts* takes the trades both accounts took and shows how much more one made per trade, and how much of that is
  the spread, slippage or commission. *Costs by stop size* shows how a tighter stop makes the same commission a bigger
  share of 1R.
- **Confidence & fundamentals** shows whether your high-confidence trades, and trades tagged *aligned*, actually
  earn more, before you raise size on them. The confidence analysis appears once 30+ trades carry a score.
  Heart rate and HRV analysis appears once 30+ trades carry a reading. Log those under
  "+ fundamental alignment, HR / HRV" in the entry prompt.
- **Diary** (in *Trade review & diary*): a short session review and a 1–5 rating each day. It's shared with the
  AI only if note sharing is on.
