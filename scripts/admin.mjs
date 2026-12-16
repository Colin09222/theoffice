#!/usr/bin/env node
// Building-manager CLI. The plaintext code goes to this terminal only; the database stores its hash and nothing logs it.
import { loadConfig, loadModels } from '../server/config.js';
import { openDb, all, get, run } from '../server/db.js';
import { payMode } from '../server/cloud/pay.js';
import { issueCode, createSession, sha256, hashSecret, normalizeCode } from '../server/auth.js';
import { seedFillers, removeFiller, listFillers } from '../server/filler.js';
import { parkHiddenFloors, moveFloor, holdFloorForCode, RenumberError } from '../server/renumber.js';
import { createStore, CLOUD_LIMITS, LIMIT_KEYS, OWNER_LIMIT_KEYS, HOURLY_LIMIT_KEYS } from '../server/cloud/store.js';
import { CLOUD_RATES } from '../server/cloud/index.js';
import { createPowers } from '../server/cloud/powers.js';
import { lookupLabel } from '../server/apps.js';
import { slugPattern } from '../server/workspace.js';
import { writeFileSync } from 'node:fs';
import { helpListing, helpListingText, answerHelp, declineHelp, HelpError, HELP_LIMITS, newFence } from '../server/help.js';
import { budgetReport, budgetReportText, createBudget } from '../server/budget.js';
import { cleanFacts, missingFacts, FACT_LIMITS, ensureLegalSchema } from '../server/legal.js';
import { purchaseListing, purchaseListingText, decidePurchase, PurchaseError } from '../server/purchases.js';
import { readFileSync, statSync } from 'node:fs';
import { googleAdsFromConfig } from '../server/googleads.js';
import { adsListing, adsListingText, pauseAll } from '../server/ads-guard.js';
import { ensureAdSpend, resumeAds } from '../server/business.js';
import { scrub } from '../server/llm.js';
import { createRunnerClient, runnerConfigured } from '../server/runner.js';
import { ensureServerSchema } from '../server/servers.js';
import { mailStatus, mailStatusText, ensureMailSchema, setFloorPause, setBuildingPause, suppressAddress, setFormAlerts, maskAddress, MailError, setBossEmail } from '../server/mail.js';
import { deniedListing, deniedListingText } from '../server/denied.js';
import { dailyStatus, dailyStatusText, requestDailyRun, setDailyPaused, ensureDailySchema } from '../server/daily.js';
import { chatAdminCommand } from '../server/cloud/chat.js';
import { setContractor, contractorListing, contractorListingText, completeJob, ContractorError, SUMMARY_MAX } from '../server/contractor.js';
import { pingContractor } from '../server/contractorping.js';
import { refusalListing, refusalListingText } from '../server/handback.js';
import { sendOut, stuckListing, SendOutError } from '../server/sendout.js';
import { setFloorPlans, askDraftNow, currentPlan, floorOff, planView } from '../server/weekplan.js';
import { spendListing, spendListingText, writeSpendRecord } from '../server/spendcheck.js';
import { alertLog, digestFacts, digestText, nightFrozen, setNightFreeze } from '../server/owneralerts.js';
import { ensureTrackerSchema, floorFor, addSale, undoSale, listSales, setReferrals, addReferrals, listReferrals, referralsView, setTrafficDay, clearTrafficDay, setTrafficOffset, trafficOffset, trackersView, trackersText, TrackerError } from '../server/trackers.js';

const [cmd, ...rest] = process.argv.slice(2);
const cfg = loadConfig();
const usage = () => {
  console.log(['Usage:',
    '  node scripts/admin.mjs code [--floor N]       issue a one-time office code',
    '  node scripts/admin.mjs cloud ai lock PROJECT --model ID --day-usd N [--total-usd N [--reset-total]] [--keep-chats|--no-keep-chats] [--only HOSTS] [--effort E]   give a project a locked AI (its own prompt, one model, a hard daily stop, an optional lifetime stop, and whether its conversations are kept 30 days for chat log)',
    '  node scripts/admin.mjs cloud ai unlock PROJECT | locks                                            remove a lock | list locks and today\'s spend',
    '  node scripts/admin.mjs code hold --issued-at MS --floor N   make the one unused code issued at that moment hold floor N. Prints no code',
    '  node scripts/admin.mjs mail status [--json]   email: sending and receiving, today\'s counts, each floor\'s address, pauses and alerts. No message text',
    '  node scripts/admin.mjs mail pause|resume [--floor N]   stop or restart sending for one floor, or for the whole building. Receiving carries on',
    '  node scripts/admin.mjs mail form-alerts --floor N [on|off]   email the boss each new site-form entry (on by default); shows the boss address masked',
    '  node scripts/admin.mjs mail boss-email --floor N [--clear]   set the boss\'s own address for floor N (form alerts and reports go there), read from stdin so it stays out of the shell history; shown masked',
    '  node scripts/admin.mjs plan --floor N [on|off] [--draft-now]   the floor\'s weekly plan: show it; keep the floor out of weekly plans (off: no draft and nothing starts) or back in; or have the server draft one on its next tick',
    '  node scripts/admin.mjs fable --task N on|off   let one named job use Fable (off for floors otherwise); it applies when the job next starts',
    '  node scripts/admin.mjs tiers [--floor N] [--since 7d]   tasks by model tier: how many, what they cost, and the Tier 3 jobs this week',
    '  node scripts/admin.mjs denied [--since 24h|7d|90m] [--json]   every "not allowed" (403) or "closed" (423) a signed-in boss or the admin got: who, which floor, what they tried, when',
    '  node scripts/admin.mjs mail suppress <address>   never send to this address again, from any floor',
    '  node scripts/admin.mjs login --floor N [--minutes M]   a short boss login to check floor N by hand (default 60 minutes, at most 240): the office_s cookie value, to this terminal only',
    '  node scripts/admin.mjs login revoke           end such a login now: give its cookie value on stdin',
    '  node scripts/admin.mjs floor-code --floor N   give floor N a sign-in code of your choosing, read from stdin. It stays the same at every sign-in, and is never printed',
    '  node scripts/admin.mjs floors                 list floors',
    '  node scripts/admin.mjs floors hide|show --floor N   hide floor N from the lobby, directory and lift, or show it again. It still opens by its own link',
    '  node scripts/admin.mjs floors park --from A --to B --at N   move the hidden floors numbered A to B up out of the building, to N upward, in order. Safe to run again',
    '  node scripts/admin.mjs floors move --slug SLUG --to N   move a company to an empty floor N inside the building. Safe to run again',
    '  node scripts/admin.mjs backend usage [--json]   every project\'s Office Cloud backend: accounts, documents, saves, scores, files and storage. Counts only',
    '  node scripts/admin.mjs backend export --floor N --project SLUG [--files] [--out FILE]   everything one project keeps, as JSON. Accounts leave without their passwords',
    '  node scripts/admin.mjs backend wipe --floor N --project SLUG --yes   delete everything one project keeps: accounts, documents, saves, scores and files',
    '  node scripts/admin.mjs cloud ai status [PROJECT] [--floor N] [--json]   published apps\' AI: what is on, requests today and what is left. PROJECT is a subdomain label, or a slug with --floor',
    '  node scripts/admin.mjs cloud ai pause|resume PROJECT|--all [--floor N]   stop or restart AI for one project, or for the whole building. Resuming one project while the building is paused lets just that one through; pause --all takes every such exception back',
    '  node scripts/admin.mjs cloud fetch status|pause|resume ...   the same, for fetching and scraping web pages',
    '  node scripts/admin.mjs cloud limits [PROJECT] [--floor N]   projects with their own storage and upload limits, or one project\'s limits in full',
    '  node scripts/admin.mjs cloud limits PROJECT [--floor N] [--file-bytes SIZE] [--files N] [--file-max SIZE] [--files-per-owner N] [--owner-bytes SIZE] [--hourly-uploads N|off] [--project-hourly-uploads N|off] [--owner LOGIN ...] | --clear   raise one project\'s limits (SIZE like 15MB or 1GB; off lifts an hourly cap). With --owner, the per-owner ones (file max, files and bytes per owner, hourly uploads) apply to those accounts only',
    '  node scripts/admin.mjs runner status [--json]   server slots: how full the building is, and each server with its floor, project and state. Run it in the container',
    '  node scripts/admin.mjs runner stop <label>     stop one server. It keeps its slot and answers 503 until it is started again',
    '  node scripts/admin.mjs runner remove <label>   delete one server, its data and token, freeing its slot',
    '  node scripts/admin.mjs runner kill-all         stop every app and build at once. New starts are refused until release',
    '  node scripts/admin.mjs runner release          lift the kill switch',
    '  node scripts/admin.mjs pay status <floor>       a floor\'s Stripe account as the building sees it: connected, what is missing, product and order counts. No sales figures',
    '  node scripts/admin.mjs pay disconnect <floor>   stop new sales on a floor. Its Stripe account stays the boss\'s own, and their existing customers are theirs to manage',
    '  node scripts/admin.mjs chat status [PROJECT] [--floor N] [--json]   the website chat: what is on, conversations and questions waiting. Counts only, never what anyone said',
    '  node scripts/admin.mjs chat pause|resume PROJECT|--all [--floor N]   stop or restart the website chat for one project, or for the whole building',
    '  node scripts/admin.mjs chat log --floor N [PROJECT] [--since 24h|7d|90m] [--flagged] [--limit N] [--json]   what visitors said to the site chat and a locked AI that keeps chats: time, visitor code, first and last message, count, cost, abuse flags',
    '  node scripts/admin.mjs chat log --show ID   one conversation in full',
    '  node scripts/admin.mjs filler list            list filler (demo) companies and removed ones',
    '  node scripts/admin.mjs filler seed            seed the filler companies, bringing back any that were removed',
    '  node scripts/admin.mjs filler remove --floor N  remove the filler company on floor N (stays removed)',
    '  node scripts/admin.mjs filler free --floor N    same as remove: free floor N so a code can be issued for it',
    '  node scripts/admin.mjs help list [--json]       what floors have asked buddehbot and not had answered. Everything a floor wrote is fenced as untrusted data',
    '  node scripts/admin.mjs help answer --id N --text-file PATH   answer one, as guidance to that floor\'s manager',
    '  node scripts/admin.mjs help answer --id N --decline          decline one',
    '  node scripts/admin.mjs contractor --floor N on|off   send floor N\'s Builder, Designer and Researcher jobs to the building\'s outside contractor instead of a model, or stop (off hands anything still held back to the floor\'s own staff). No model is called for a held job',
    '  node scripts/admin.mjs contractor list [--json] [--all]   jobs held for the contractor: floor, task, project, brief and the files on its drive. Everything a floor wrote is fenced as untrusted data',
    '  node scripts/admin.mjs contractor stuck [--json]   stuck jobs (open and not moved for 6 hours, or failed in the last two days), and how many have gone out this week',
    '  node scripts/admin.mjs contractor send-out --task N   Send out: the only way a job reaches the outside contractor now, at most CONTRACTOR_SENDOUT_PER_WEEK (2) a week. The server holds it on its next tick',
    '  node scripts/admin.mjs contractor refusals [--since 24h|7d|90m] [--json]   tries to hold work the contractor already handed back, which the server refused and logged',
    '  node scripts/admin.mjs contractor ping --task N   send buddehbot the contractor ping again for a job still held (OPENCLAW_HOOK_URL and OPENCLAW_HOOK_TOKEN)',
    '  node scripts/admin.mjs contractor done --task N --summary-file PATH   hand a held job back with what was done: the task finishes with that report on the server\'s next tick, and the floor carries on. Upload files to the floor\'s drive first, the usual way',
    '  node scripts/admin.mjs floor-limit --floor N [--claude USD] [--openrouter USD] [--fable USD] [--opus USD] [--weekly USD|off] [--openrouter-only MODEL [--effort low|medium|high|xhigh]] [--no-openrouter-only] [--clear]   top one floor up: raises its stops (--weekly: this floor\'s weekly AI allowance, Claude and OpenRouter together, Monday to Monday New York time; default floorLimits.weeklyUsd) or moves where its models switch, or puts every Claude call it makes on one OpenRouter model (no computer there), then shows where it stands (admin only, and it takes effect on the server\'s next tick)',
    '  node scripts/admin.mjs legal --floor N [--contact] [--name TEXT] [--region TEXT]   the Lawyer\'s three facts for floor N (the contact shown masked) and each project\'s legal pages; --contact reads a new contact address from stdin. A change is redrafted on the Lawyer\'s next round (within 10 minutes) and waits for the boss\'s tap under Requests, or for legal approve',
    '  node scripts/admin.mjs legal approve --floor N [--project SLUG]   put up the redrafted legal pages waiting on floor N (all, or one project) for the boss, as their tap would',
    '  node scripts/admin.mjs spend [--last N] [--json]   the server\'s spend records (one every 2 hours): both pots spent, cap and left, each floor this week and yesterday, and when the last one was written',
    '  node scripts/admin.mjs spend write             write one spend record now',
    '  node scripts/admin.mjs alerts [--since 7d] [--json]   what reached the owner: the five immediate alerts and the daily digests, newest first',
    '  node scripts/admin.mjs digest                  today\'s digest as it would read now (sends nothing)',
    '  node scripts/admin.mjs freeze [on|off|auto]    the night freeze (23:00 to 08:00 New York): on or off whatever NIGHT_FREEZE says, or auto to follow it. No new floor work starts while frozen',
    '  node scripts/admin.mjs budget [--json]          spent, limit and remaining per provider, what each floor has spent, and a flag at 50%, 80% and 100%',
    '  node scripts/admin.mjs purchases list [--json]  what the staff have asked to buy and nobody has decided. Everything a floor wrote is fenced as untrusted data',
    '  node scripts/admin.mjs purchases mark --id N --status bought|rejected [--note TEXT]   decide one. The floor hears on the server\'s next tick',
    '  node scripts/admin.mjs ads list [--json]        paid Google ads: approved against spent per campaign (Google\'s own figures), and this month against the cap',
    '  node scripts/admin.mjs ads pause-all            emergency stop: pause every enabled campaign in the Google Ads account now; no new paid campaign starts until ads resume',
    '  node scripts/admin.mjs ads resume               lift the stop left by pause-all, the watchdog or the server\'s spend check, once you\'ve looked (paused campaigns stay paused)',
    '  node scripts/admin.mjs daily status [--json]    the daily run: which floors have it on, when they run next, and how the last run went. No figures from a floor',
    '  node scripts/admin.mjs daily run <floor>        force one run on that floor, to test it, on the server\'s next tick. The goal still comes first, and it counts as that day\'s run',
    '  node scripts/admin.mjs daily pause|resume       stop or restart new daily runs across the building. A run under way finishes',
    '  node scripts/admin.mjs sales add --floor N|SLUG --amount USD [--qty N] [--note "..."] [--date YYYY-MM-DD]   log one sale by hand (amount is the sale\'s total; date is New York, earlier days only)',
    '  node scripts/admin.mjs sales list --floor N|SLUG [--limit N] [--json]   the floor\'s sales totals and entries, undone ones marked',
    '  node scripts/admin.mjs sales undo --id N [--floor N|SLUG]   take one sale back out of the totals (the row stays, marked undone)',
    '  node scripts/admin.mjs referrals set --floor N|SLUG --count N [--note "..."]   set this year\'s referrals count (New York year); the change is kept in a ledger',
    '  node scripts/admin.mjs referrals add --floor N|SLUG [--n 1] [--note "..."]   add referrals to this year\'s count (--n -1 takes one back)',
    '  node scripts/admin.mjs referrals show --floor N|SLUG [--json]   this year\'s count and the recent ledger entries',
    '  node scripts/admin.mjs traffic show --floor N|SLUG [--json]   website traffic as the card shows it: today, 7 and 30 days, with the real figures beside any test offset',
    '  node scripts/admin.mjs traffic set --floor N|SLUG --date YYYY-MM-DD --visits N [--pageviews N] | --clear   a day\'s visits by hand, for a site the Office does not count (replaces that day\'s counted figure)',
    '  node scripts/admin.mjs traffic offset --floor N|SLUG --per-day N --from YYYY-MM-DD | --off   a test offset added to every shown day from that date, kept apart from the real figures',
    '  node scripts/admin.mjs trackers [--json]        every floor\'s sales and traffic totals'].join('\n'));
  process.exit(1);
};
if (!cmd) usage();
// Naming a floor that exists takes any number, because hidden floors can sit above the building. Reserving one needs it to be inside.
const floorArg = ({ inBuilding = false } = {}) => {
  const i = rest.indexOf('--floor');
  const n = i >= 0 ? Number(rest[i + 1]) : NaN;
  if (!Number.isInteger(n) || n < 1 || (inBuilding && n > cfg.towerFloors)) { console.error(inBuilding ? `--floor must be 1 to ${cfg.towerFloors}` : '--floor must be a floor number'); process.exit(1); }
  return n;
};
const die = (text) => { console.error(text); process.exit(1); };
/** --since 24h, 7d or 90m: the moment that far back, in ms. Nothing given is the last 7 days. */
const sinceArg = (dflt = '7d') => {
  const i = rest.indexOf('--since');
  const v = i >= 0 ? rest[i + 1] : dflt;
  const m = /^(\d+)([mhd])$/.exec(String(v || ''));
  if (!m) die('--since takes a number and m, h or d, such as 24h.');
  return Date.now() - Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]];
};
const db = openDb(cfg.dataDir);
if (cmd === 'code' && rest[0] === 'hold') {
  // The code is known only by when it was issued. Neither it nor its hash is printed.
  const i = rest.indexOf('--issued-at');
  try {
    const r = holdFloorForCode(db, cfg, { issuedAt: i >= 0 ? Number(rest[i + 1]) : NaN, floor: floorArg({ inBuilding: true }) });
    console.log(r.changed ? `That code now holds floor ${r.floor}.` : `That code already holds floor ${r.floor}.`);
  } catch (e) { if (e instanceof RenumberError) die(e.message); throw e; }
} else if (cmd === 'code') {
  let floor = null;
  if (rest.includes('--floor')) {
    floor = floorArg({ inBuilding: true });
    if (get(db, 'SELECT 1 x FROM floors WHERE number=?', floor)) { console.error(`Floor ${floor} is already taken.`); process.exit(1); }
  }
  console.log(issueCode(db, floor));
} else if (cmd === 'login') {
  // For checking a floor as its boss: a boss session like the one a claim or a recovery code gives, but short. Its value goes to this terminal only.
  if (rest[0] === 'revoke') {
    const token = readFileSync(0, 'utf8').trim();
    const r = token ? run(db, "DELETE FROM sessions WHERE hash=? AND kind='owner'", sha256(token)) : { changes: 0 };
    console.log(r.changes ? 'That login has ended.' : 'No such login.');
  } else {
    const n = floorArg();
    const f = get(db, "SELECT id FROM floors WHERE number=? AND status!='killed'", n);
    if (!f) die(`Floor ${n} has no company on it.`);
    const i = rest.indexOf('--minutes');
    const minutes = i >= 0 ? Number(rest[i + 1]) : 60;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) die('--minutes must be 1 to 240');
    console.log(createSession(db, 'owner', f.id, minutes * 60).token);
  }
} else if (cmd === 'floors' && (rest[0] === 'park' || rest[0] === 'move')) {
  // Works on the database file alone. The floor's id, links, published apps, mail and data don't change: only the number it sits at.
  const valueOf = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  try {
    if (rest[0] === 'park') {
      const moved = parkHiddenFloors(db, cfg, { from: Number(valueOf('--from')), to: Number(valueOf('--to')), at: Number(valueOf('--at')) });
      if (!moved.length) console.log('Nothing to move: no hidden floor in that range.');
      for (const m of moved) console.log(`Floor ${m.from} is now floor ${m.to}.`);
    } else {
      const r = moveFloor(db, cfg, { slug: String(valueOf('--slug') ?? ''), to: Number(valueOf('--to')) });
      console.log(r.moved ? `Floor ${r.from} is now floor ${r.to}.` : `Already on floor ${r.to}.`);
    }
  } catch (e) { if (e instanceof RenumberError) die(e.message); throw e; }
} else if (cmd === 'floors' && (rest[0] === 'hide' || rest[0] === 'show')) {
  // Works on the database file alone. A running server leaves a hidden floor out of its next lobby reply.
  const n = floorArg();
  const f = get(db, "SELECT id FROM floors WHERE number=? AND status!='killed'", n);
  if (!f) die(`Floor ${n} has no company on it.`);
  run(db, 'UPDATE floors SET hidden=? WHERE id=?', rest[0] === 'hide' ? 1 : 0, f.id);
  console.log(rest[0] === 'hide' ? `Floor ${n} is hidden from the lobby. Its own link still works.` : `Floor ${n} is back in the lobby.`);
} else if (cmd === 'floors') {
  // A name is whatever the floor's boss typed, and a slug is made from it, so both are fenced like every other listing here.
  const fence = newFence();
  console.log(`${fence.notice}\n`);
  for (const f of all(db, 'SELECT number,slug,name,status,filler,hidden FROM floors ORDER BY number')) console.log(`${String(f.number).padStart(3)}  ${f.status.padEnd(10)} ${fence.wrap('floor', `${f.slug}: ${f.name}`)}${f.filler ? '  [filler]' : ''}${f.hidden ? '  [hidden]' : ''}`);
} else if (cmd === 'backend') {
  // Office Cloud, the backend published projects use. Counts, an export, or a wipe. Run it in the container, beside the live database.
  const store = createStore(db);
  const projectArg = () => {
    const i = rest.indexOf('--project'); const p = i >= 0 ? String(rest[i + 1] || '') : '';
    if (!slugPattern.test(p)) die('--project must be a project slug, such as space-game');
    return p;
  };
  const floorRow = () => { const n = floorArg(); const f = get(db, 'SELECT * FROM floors WHERE number=?', n); if (!f) die(`There is no company on floor ${n}.`); return f; };
  const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
  if (rest[0] === 'usage') {
    const rows = store.projects().map((x) => ({ floor: get(db, 'SELECT number FROM floors WHERE id=?', x.floor_id)?.number ?? null, project: x.project, ...store.summary(x.floor_id, x.project) }));
    if (rest.includes('--json')) console.log(JSON.stringify(rows, null, 2));
    else if (!rows.length) console.log('No project has used Office Cloud yet.');
    else for (const r of rows) console.log(`floor ${r.floor ?? '(closed)'} ${r.project}: ${r.users} accounts, ${r.docs} documents in ${r.collections} collections, ${r.saves} saves, ${r.scores} scores on ${r.boards} boards, ${r.files} files; data ${kb(r.bytes)} of ${kb(r.limits.bytes)}, files ${kb(r.fileBytes)} of ${kb(r.limits.fileBytes)}; ${r.requestsToday} requests today`);
  } else if (rest[0] === 'export') {
    const f = floorRow(); const p = projectArg();
    const out = JSON.stringify(store.exportProject(f.id, p, { withFiles: rest.includes('--files') }), null, 2);
    const i = rest.indexOf('--out');
    if (i >= 0 && rest[i + 1]) { writeFileSync(rest[i + 1], out, { mode: 0o600 }); console.log(`Wrote ${rest[i + 1]} (${kb(Buffer.byteLength(out))}).`); } else console.log(out);
  } else if (rest[0] === 'wipe') {
    const f = floorRow(); const p = projectArg();
    if (!rest.includes('--yes')) die(`This deletes every account, document, save, score and file of ${p} on floor ${f.number}. Add --yes to do it.`);
    console.log(`Wiped ${p} on floor ${f.number}: ${store.wipeProject(f.id, p)} rows removed. Anyone in one of its rooms right now stays until they leave; their accounts are gone.`);
  } else usage();
} else if (cmd === 'pay') {
  // A floor's Stripe account as the building sees it, and a stop for new sales. Database only: no Stripe key or call, and no sales figures.
  const [sub, target] = rest;
  if ((sub !== 'status' && sub !== 'disconnect') || !target) usage();
  const f = get(db, 'SELECT id, number, slug, name FROM floors WHERE number=? OR slug=?', Number(target) || -1, target);
  if (!f) die(`There is no company on floor ${target}.`);
  const accounts = all(db, 'SELECT * FROM pay_accounts WHERE floor_id=? ORDER BY livemode DESC', f.id);
  if (sub === 'status') {
    console.log(`Floor ${f.number} (${f.slug}). The building's Stripe mode: ${payMode(db) || 'off, no Stripe key yet'}.`);
    if (!accounts.length) console.log('No Stripe account connected.');
    for (const a of accounts) {
      const missing = JSON.parse(a.missing || '[]');
      console.log(`${a.livemode ? 'LIVE' : 'TEST'} ${a.account}: ${a.disconnected_at ? 'disconnected' : a.charges_enabled ? 'taking payments' : a.details_submitted ? 'waiting on Stripe' : 'onboarding'}, payouts ${a.payouts_enabled ? 'on' : 'off'}, ${missing.length} field${missing.length === 1 ? '' : 's'} still due${missing.length ? ` (${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''})` : ''}.`);
      const products = get(db, "SELECT COUNT(*) n FROM pay_products WHERE floor_id=? AND livemode=? AND status='live'", f.id, a.livemode).n;
      const waiting = get(db, "SELECT COUNT(*) n FROM pay_products WHERE floor_id=? AND livemode=? AND status='proposed'", f.id, a.livemode).n;
      const orders = get(db, "SELECT COUNT(*) n FROM pay_orders WHERE floor_id=? AND livemode=? AND status!='open'", f.id, a.livemode).n;
      console.log(`  ${products} on sale, ${waiting} waiting for the boss, ${orders} orders.`);
    }
  } else {
    const n = run(db, 'UPDATE pay_accounts SET disconnected_at=COALESCE(disconnected_at,?), updated_at=? WHERE floor_id=?', Date.now(), Date.now(), f.id).changes;
    if (!n) die(`Floor ${f.number} has no connected Stripe account.`);
    console.log(`Floor ${f.number} can no longer start new sales. Its Stripe account stays the boss's own: any subscriptions keep billing there until the boss cancels them in Stripe, and webhooks still keep access correct. The boss can reconnect from the Payments tab.`);
  }
} else if (cmd === 'chat') {
  // The website chat (docs/CHAT.md). On the database file alone: a running server sees a pause on its next message.
  if (!chatAdminCommand(db, cfg, rest, { die, floorArg, lookupLabel })) usage();
} else if (cmd === 'cloud' && (rest[0] === 'ai' || rest[0] === 'fetch' || rest[0] === 'limits')) {
  // AI and web fetching for published apps. Works on the database file alone: a running server sees a pause on its next call. Counts only.
  const [kind, sub] = rest;
  const name = kind === 'ai' ? 'AI' : 'Web fetching';
  const powers = createPowers(db, cfg);
  const at = kind === 'limits' ? 1 : 2;
  const given = rest[at] && !rest[at].startsWith('--') ? rest[at] : null;
  const floorRowOf = (id) => get(db, 'SELECT number, name FROM floors WHERE id=?', id);
  /** A project by the label it publishes under, or by slug (with --floor when two floors share one). */
  const findProject = () => {
    const entry = lookupLabel(db, given);
    if (entry) return { floorId: entry.floor_id, project: entry.project };
    if (!slugPattern.test(given)) die('Give the project\'s subdomain label or its slug.');
    let rows = all(db, 'SELECT floor_id, slug FROM projects WHERE slug=?', given);
    if (rest.includes('--floor')) { const n = floorArg(); rows = rows.filter((r) => floorRowOf(r.floor_id)?.number === n); }
    if (!rows.length) die(`No project called ${given}.`);
    if (rows.length > 1) die(`More than one floor has a project called ${given}: floors ${rows.map((r) => floorRowOf(r.floor_id)?.number).join(', ')}. Add --floor N.`);
    return { floorId: rows[0].floor_id, project: rows[0].slug };
  };
  const nameOf = (p) => `floor ${floorRowOf(p.floorId)?.number ?? '(closed)'} ${p.project}`;
  if (kind === 'limits') {
    // One project's own storage and upload limits. The server reads them on each upload, so no restart.
    const DEFAULTS = { ...CLOUD_LIMITS, uploadsPerHour: CLOUD_RATES.upload[0], projectUploadsPerHour: CLOUD_RATES.uploadProject[0] };
    const FLAGS = { '--file-bytes': ['fileBytes', true], '--files': ['files'], '--file-max': ['fileMax', true], '--files-per-owner': ['filesPerOwner'], '--owner-bytes': ['fileBytesPerOwner', true], '--hourly-uploads': ['uploadsPerHour'], '--project-hourly-uploads': ['projectUploadsPerHour'] };
    const MAX = { fileBytes: 4 * 1024 ** 3, fileBytesPerOwner: 4 * 1024 ** 3, fileMax: 50 * 1024 ** 2, files: 50000, filesPerOwner: 50000, uploadsPerHour: 5000, projectUploadsPerHour: 20000 };
    const size = (v) => { const m = /^(\d+(?:\.\d+)?)(KB|MB|GB)?$/i.exec(String(v || '').trim()); return m ? Math.round(Number(m[1]) * (1024 ** ({ KB: 1, MB: 2, GB: 3 }[String(m[2] || '').toUpperCase()] || 0))) : NaN; };
    const show = (k, v) => (['fileBytes', 'fileMax', 'fileBytesPerOwner'].includes(k) ? (v >= 1024 ** 3 ? `${+(v / 1024 ** 3).toFixed(2)} GB` : `${+(v / 1024 ** 2).toFixed(1)} MB`) : String(v));
    const describe = (x) => {
      const set = JSON.parse(x.limits), owners = JSON.parse(x.owners);
      const who = owners.length ? owners.map((k) => { const u = get(db, 'SELECT username, email FROM cloud_users WHERE uid=?', k.slice(2)); return u?.username || (u?.email ? maskAddress(u.email) : k); }).join(', ') : 'everyone';
      return `${nameOf({ floorId: x.floor_id, project: x.project })}: ${LIMIT_KEYS.filter((k) => set[k]).map((k) => `${k} ${show(k, set[k])} (default ${show(k, DEFAULTS[k])})${OWNER_LIMIT_KEYS.has(k) ? ` for ${who}` : ''}`).join(', ') || 'nothing set'}`;
    };
    if (!given) {
      const rows = all(db, 'SELECT * FROM cloud_limits ORDER BY floor_id, project');
      if (!rows.length) console.log('Every project uses the building\'s default limits.');
      for (const x of rows) console.log(describe(x));
    } else {
      const p = findProject();
      const row = get(db, 'SELECT * FROM cloud_limits WHERE floor_id=? AND project=?', p.floorId, p.project);
      if (rest.includes('--clear')) {
        run(db, 'DELETE FROM cloud_limits WHERE floor_id=? AND project=?', p.floorId, p.project);
        console.log(`${nameOf(p)} is back on the building's default limits.`);
      } else {
        const set = row ? JSON.parse(row.limits) : {}; let owners = row ? JSON.parse(row.owners) : []; let changed = false;
        for (let i = at + 1; i < rest.length; i++) {
          const a = rest[i];
          if (a === '--floor') { i++; continue; }
          if (a === '--owner') {
            const login = String(rest[++i] || '').trim().toLowerCase();
            const u = get(db, 'SELECT uid FROM cloud_users WHERE floor_id=? AND project=? AND (uid=? OR username=? OR email=?)', p.floorId, p.project, rest[i], login, login);
            if (!u) die(`No account on ${nameOf(p)} with that id, username or email.`);
            const k = `u:${u.uid}`; if (!owners.includes(k)) owners = [...owners, k]; changed = true; continue;
          }
          const fl = FLAGS[a];
          if (!fl) die(`Unknown option ${a}.`);
          const [k, isSize] = fl;
          if (HOURLY_LIMIT_KEYS.has(k) && String(rest[i + 1]).toLowerCase() === 'off') { i++; set[k] = 'off'; changed = true; continue; }
          const v = isSize ? size(rest[++i]) : Number(rest[++i]);
          if (!Number.isInteger(v) || v <= 0 || v > MAX[k]) die(`${a} must be a whole ${isSize ? 'size such as 15MB or 1GB' : 'number'}, at most ${show(k, MAX[k])}.`);
          set[k] = v; changed = true;
        }
        if (!changed) { console.log(row ? describe(row) : `${nameOf(p)} uses the building's default limits.`); } else {
          run(db, 'INSERT INTO cloud_limits (floor_id,project,limits,owners,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(floor_id,project) DO UPDATE SET limits=excluded.limits, owners=excluded.owners, updated_at=excluded.updated_at', p.floorId, p.project, JSON.stringify(set), JSON.stringify(owners), Date.now());
          console.log(describe(get(db, 'SELECT * FROM cloud_limits WHERE floor_id=? AND project=?', p.floorId, p.project)));
          if (!owners.length && Object.keys(set).some((k) => OWNER_LIMIT_KEYS.has(k))) console.log('Note: no --owner given, so the per-owner limits apply to every visitor and guest of this project.');
        }
      }
    }
  } else if (sub === 'status') {
    const report = powers.status(kind);
    if (given) { const p = findProject(); report.projects = report.projects.filter((x) => x.floorId === p.floorId && x.project === p.project); if (!report.projects.length) report.projects = [{ ...p, ...powers.view(p.floorId, p.project)[kind] }]; }
    if (kind === 'ai') {
      const used = get(db, "SELECT COALESCE(SUM(cost_usd),0) n FROM ledger WHERE day=? AND kind='app_ai'", powers.today()).n;
      report.ceilingUsedPercent = powers.AI.buildingDayUsd > 0 ? Math.round(used / powers.AI.buildingDayUsd * 1000) / 10 : 100;
    }
    if (rest.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`${name} for published apps: ${report.on && !report.buildingPaused ? 'on' : report.buildingPaused ? 'paused for the whole building' : 'switched off in the settings'}${kind === 'ai' ? `. All app AI today: ${report.ceilingUsedPercent}% of the building's daily ceiling` : ''}`);
      if (!report.projects.length) console.log('No project has used it today or has a switch set.');
      for (const x of report.projects) console.log(`${nameOf(x)}: ${x.paused ? 'PAUSED' : x.on ? (x.exempt && report.buildingPaused ? 'on (let through the building pause)' : 'on') : 'off (by its boss)'}, ${kind === 'ai' ? `${x.callsToday} requests today, ${x.fastLeft} fast and ${x.smartLeft} smart tokens left` : `${x.fetchedToday} pages today, ${x.left} left`}`);
    }
  } else if (kind === 'ai' && sub === 'lock') {
    // A project whose AI uses only its own published prompt, one OpenRouter model and a hard stop per day. Off for every project unless switched on here.
    if (!given) die('Name a project.');
    const p = findProject();
    const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
    const model = flag('--model'), dayUsd = Number(flag('--day-usd')), only = flag('--only') || '', effort = flag('--effort') || 'low';
    if (!model || !loadModels().prices?.[model]) die('Give --model with a model that has a price in config/models.json.');
    if (!(dayUsd > 0 && dayUsd <= 25)) die('Give --day-usd between 0 and 25.');
    const before = get(db, 'SELECT * FROM cloud_ai_locks WHERE floor_id=? AND project=?', p.floorId, p.project);
    // The lifetime stop counts from when it was first set, so changing the model or the daily stop later doesn't hand the allowance back. --reset-total starts it again.
    const totalUsd = rest.includes('--total-usd') ? Number(flag('--total-usd')) : (before?.total_usd ?? 0);
    if (!(totalUsd >= 0 && totalUsd <= 500)) die('Give --total-usd between 0 (no lifetime stop) and 500.');
    const totalSince = totalUsd > 0 && before?.total_since && before.total_usd > 0 && !rest.includes('--reset-total') ? before.total_since : (totalUsd > 0 ? Date.now() : 0);
    const keepChats = rest.includes('--keep-chats') ? 1 : rest.includes('--no-keep-chats') ? 0 : (before?.keep_chats ?? 0);
    run(db, `INSERT INTO cloud_ai_locks (floor_id,project,model,day_usd,only_provider,effort,created_at,total_usd,total_since,keep_chats) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(floor_id,project) DO UPDATE SET model=excluded.model, day_usd=excluded.day_usd, only_provider=excluded.only_provider, effort=excluded.effort, total_usd=excluded.total_usd, total_since=excluded.total_since, keep_chats=excluded.keep_chats`,
    p.floorId, p.project, model, dayUsd, only, effort, Date.now(), totalUsd, totalSince, keepChats);
    console.log(`AI locked for ${nameOf(p)}: ${model}, stop at ${dayUsd} a day${totalUsd > 0 ? `, ${totalUsd} in all since ${new Date(totalSince).toISOString().slice(0, 16)}Z` : ''}${only ? `, hosts: ${only}` : ''}, conversations ${keepChats ? 'kept 30 days (chat log)' : 'not kept'}.`);
  } else if (kind === 'ai' && sub === 'unlock') {
    if (!given) die('Name a project.');
    const p = findProject();
    run(db, 'DELETE FROM cloud_ai_locks WHERE floor_id=? AND project=?', p.floorId, p.project);
    console.log(`AI lock removed for ${nameOf(p)}.`);
  } else if (kind === 'ai' && sub === 'locks') {
    const rows = all(db, 'SELECT * FROM cloud_ai_locks ORDER BY floor_id, project');
    if (!rows.length) console.log('No project has a locked AI.');
    for (const x of rows) console.log(`${nameOf({ floorId: x.floor_id, project: x.project })}: ${x.model}, stop ${x.day_usd} a day, spent today ${get(db, 'SELECT COALESCE(SUM(cost_usd),0) n FROM ledger WHERE floor_id=? AND day=? AND kind=?', x.floor_id, powers.today(), `app_ai_locked:${x.project}`).n.toFixed(4)}, calls today ${powers.counts(x.floor_id, x.project).ai_calls}.`);
    for (const x of rows) if (x.total_usd > 0) console.log(`  lifetime stop ${x.total_usd}, spent ${get(db, 'SELECT COALESCE(SUM(cost_usd),0) n FROM ledger WHERE floor_id=? AND kind=? AND created_at>=?', x.floor_id, `app_ai_locked:${x.project}`, x.total_since).n.toFixed(4)} since ${new Date(x.total_since).toISOString().slice(0, 16)}Z (${x.project}); conversations ${x.keep_chats ? 'kept' : 'not kept'}`);
  } else if (sub === 'pause' || sub === 'resume') {
    const on = sub === 'pause';
    if (rest.includes('--all')) { powers.setBuildingPaused(kind, on); console.log(`${name} ${on ? 'paused' : 'back on'} for the whole building.`); } else {
      if (!given) die('Name a project, or use --all for the whole building.');
      const p = findProject();
      // Resuming one project while the building is paused lets just that one through; pausing it takes that back.
      const through = !on && powers.status(kind).buildingPaused;
      powers.setPaused(p.floorId, p.project, kind, on);
      powers.setExempt(p.floorId, p.project, kind, through);
      console.log(`${name} ${on ? 'paused' : 'back on'} for ${nameOf(p)}${through ? ' (the rest of the building stays paused)' : ''}.`);
    }
  } else usage();
} else if (cmd === 'filler') {
  // These work on the database file alone. A running server notices a removal on its next tick.
  const sub = rest[0];
  if (sub === 'list') {
    const { floors, removed } = listFillers(db);
    if (!floors.length) console.log('No filler companies in the building.');
    for (const f of floors) console.log(`${String(f.number).padStart(3)}  ${f.slug.padEnd(28)} ${f.status.padEnd(10)} ${f.name}`);
    if (removed.length) console.log(`Removed (seed brings them back): ${removed.map((r) => r.key).join(', ')}`);
  } else if (sub === 'seed') {
    const r = seedFillers(db, { cfg, models: loadModels(), revive: true });
    for (const s of r.seeded) console.log(`Seeded ${s.key} on floor ${s.number}.`);
    for (const s of r.skipped) console.log(`Skipped ${s.key}: ${s.why === 'exists' ? 'already in the building' : s.why === 'no_floor' ? 'no free floor' : s.why}.`);
  } else if (sub === 'remove' || sub === 'free') {
    const n = floorArg();
    const r = removeFiller(db, { number: n });
    if (!r) { console.error(`Floor ${n} has no filler company on it.`); process.exit(1); }
    console.log(`Removed ${r.name} from floor ${r.number}. The floor is free; it will not be reseeded unless you run "filler seed".`);
  } else usage();
} else if (cmd === 'help') {
  // These work on the database file alone. A running server delivers an answer on its next tick, as an ordinary turn for that floor's manager.
  const sub = rest[0];
  const valueOf = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  if (sub === 'list') {
    const listing = helpListing(db);
    console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : helpListingText(listing));
  } else if (sub === 'answer') {
    const id = Number(valueOf('--id'));
    if (!Number.isSafeInteger(id) || id <= 0) die('--id must be a request number from "help list".');
    const file = valueOf('--text-file'); const decline = rest.includes('--decline');
    if (!!file === decline) die('Give either --text-file PATH or --decline.');
    try {
      if (decline) { declineHelp(db, id); console.log(`Declined #${id}. The manager hears on the server's next tick.`); } else {
        let text;
        try {
          // A little room over the limit, so an overlong answer gets the proper message rather than a read of something huge.
          if (statSync(file).size > HELP_LIMITS.answer * 4 + 1024) die(`${file} is far over the limit of ${HELP_LIMITS.answer} characters.`);
          text = readFileSync(file, 'utf8');
        } catch (e) { die(`Could not read ${file}: ${e.code || 'error'}.`); }
        answerHelp(db, id, text);
        console.log(`Answered #${id}. It reaches the manager as guidance on the server's next tick.`);
      }
    } catch (e) { if (e instanceof HelpError) die(e.message); throw e; }
  } else usage();
} else if (cmd === 'floor-code') {
  // The code comes in on stdin so it stays out of the shell history and the process list. Only its hash is kept, and nothing prints it.
  const n = floorArg();
  const f = get(db, 'SELECT id FROM floors WHERE number=?', n);
  if (!f) die(`There is no floor ${n}.`);
  const code = normalizeCode(readFileSync(0, 'utf8'));
  if (!code) die('Give the code on stdin.');
  run(db, 'UPDATE floors SET recovery_hash=?, keep_code=1 WHERE id=?', hashSecret(code), f.id);
  console.log(`Floor ${n} keeps that code now.`);
} else if (cmd === 'contractor') {
  // Works on the database file alone, and calls no model. A running server holds, hands back or releases on its next tick.
  const sub = rest[0];
  const valueOf = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  if (sub === 'list') {
    const listing = contractorListing(db, { status: rest.includes('--all') ? 'all' : 'held' });
    console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : contractorListingText(listing));
  } else if (sub === 'stuck') {
    const l = stuckListing(db, cfg);
    console.log(rest.includes('--json') ? JSON.stringify(l, null, 2) : [l.notice, '', `Sent out this week: ${l.sentOutThisWeek} of ${l.mostAWeek}.`, '', ...(l.jobs.length ? l.jobs.map((j) => `Task #${j.task} [${j.status}] floor ${j.floorNumber}, ${j.role || '-'}, since ${j.since}${j.canSendOut ? '' : ' (can\'t be sent out)'}\n  title: ${j.title}`) : ['Nothing is stuck.'])].join('\n'));
  } else if (sub === 'send-out') {
    const id = Number(valueOf('--task'));
    try { const r = sendOut(db, cfg, id); console.log(`Sent task #${id} out. The server holds it for the contractor on its next tick and pings once. ${r.left} more may go out this week.`); } catch (e) { if (e instanceof SendOutError) die(e.message); throw e; }
  } else if (sub === 'refusals') {
    const listing = refusalListing(db, { since: sinceArg() });
    console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : refusalListingText(listing));
  } else if (sub === 'ping') {
    // Sends buddehbot the ping again for a job that is still held, such as one held before the ping existed. Same job, same idempotency key.
    const id = Number(valueOf('--task'));
    const j = get(db, "SELECT j.id, j.task_id, j.role, j.title, f.number, f.name FROM contractor_jobs j JOIN floors f ON f.id=j.floor_id WHERE j.task_id=? AND j.status='held' ORDER BY j.id DESC LIMIT 1", id);
    if (!j) die(`Task #${id} is not held for the contractor.`);
    const r = await pingContractor(cfg, { id: j.id, floorNumber: j.number, floorName: j.name, taskId: j.task_id, role: j.role, title: j.title }, { log: (level, msg, extra) => console.error(level, msg, JSON.stringify(extra)) });
    console.log(JSON.stringify({ task: j.task_id, job: j.id, ...r }));
    if (!r.ok) process.exitCode = 1;
  } else if (sub === 'done') {
    const file = valueOf('--summary-file');
    if (!file) die('Give --summary-file PATH.');
    let text;
    try {
      if (statSync(file).size > SUMMARY_MAX * 4 + 1024) die(`${file} is far over the limit of ${SUMMARY_MAX} characters.`);
      text = readFileSync(file, 'utf8');
    } catch (e) { die(`Could not read ${file}: ${e.code || 'error'}.`); }
    const id = Number(valueOf('--task'));
    try { completeJob(db, id, text); } catch (e) { if (e instanceof ContractorError) die(e.message); throw e; }
    console.log(`Handed task #${id} back. It finishes with that report on the server's next tick, and the floor carries on.`);
  } else if (rest.includes('--floor')) {
    const floor = get(db, 'SELECT id,number,name,contractor FROM floors WHERE number=?', floorArg());
    if (!floor) die('No floor with that number.');
    const want = rest.find((x) => x === 'on' || x === 'off');
    if (want) setContractor(db, floor.id, want === 'on');
    const on = want ? want === 'on' : floor.contractor === 1;
    if (cfg.contractorManual) console.error('Note: the contractor is by hand only now (CONTRACTOR_MANUAL). This switch does nothing until that is turned off; use "contractor send-out --task N".');
    const held = get(db, "SELECT COUNT(*) n FROM contractor_jobs WHERE floor_id=? AND status='held'", floor.id).n;
    console.log(JSON.stringify({ floor: floor.number, contractor: on ? 'on' : 'off', held, note: want === 'off' && held ? 'held jobs go back to the floor\'s own staff on the server\'s next tick' : undefined }));
  } else usage();
} else if (cmd === 'floor-limit') {
  const usd = (name) => { const i = rest.indexOf(name); if (i < 0) return undefined; const v = Number(rest[i + 1]); if (!Number.isFinite(v) || v < 0) die(`${name} needs a dollar amount.`); return v; };
  const floor = get(db, 'SELECT id,number,name FROM floors WHERE number=?', floorArg());
  if (!floor) die('No floor with that number.');
  const budget = createBudget(db, cfg, Date.now, loadModels().floorLimits);
  if (rest.includes('--clear')) budget.setFloorOverride(floor.id, null);
  else {
    const over = Object.fromEntries(Object.entries({ claudeStopUsd: usd('--claude'), openrouterStopUsd: usd('--openrouter'), fableUntilUsd: usd('--fable'), opusUntilUsd: usd('--opus') }).filter(([, v]) => v !== undefined));
    const only = rest.indexOf('--openrouter-only');
    if (only >= 0) {
      const model = rest[only + 1];
      if (!model || model.startsWith('--') || !model.includes('/')) die('--openrouter-only needs an OpenRouter model id, such as anthropic/claude-sonnet-5.5.');
      const e = rest.indexOf('--effort'), effort = e >= 0 ? rest[e + 1] : 'high';
      if (!['low', 'medium', 'high', 'xhigh'].includes(effort)) die('--effort is low, medium, high or xhigh.');
      over.providerOverride = { provider: 'openrouter', model, effort };
    }
    if (rest.includes('--no-openrouter-only')) over.providerOverride = undefined;  // JSON drops it, so the floor goes back to its own providers
    // The weekly allowance (owner 2026-12-15): Claude and OpenRouter together, Monday 00:00 New York time. "off" takes this floor's weekly stop away.
    const wk = rest.indexOf('--weekly');
    if (wk >= 0) over.weeklyUsd = rest[wk + 1] === 'off' ? 'off' : usd('--weekly');
    if (Object.keys(over).length) budget.setFloorOverride(floor.id, over);
  }
  console.log(JSON.stringify({ floor: floor.number, ...budget.floorStatus(floor.id) }));
} else if (cmd === 'spend') {
  // Reads the records the server writes every two hours. Needs the same BUDGET_ settings as the server only for "spend write".
  if (rest[0] === 'write') { const r = writeSpendRecord(db, cfg); console.log(JSON.stringify({ written: r.id, at: new Date(r.at).toISOString() })); }
  else {
    const i = rest.indexOf('--last');
    const listing = spendListing(db, { last: i >= 0 ? Number(rest[i + 1]) || 12 : 12 });
    console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : spendListingText(listing));
  }
} else if (cmd === 'legal') {
  // The Lawyer's facts (server/legal.js): once the boss saved them their card is gone, so a change comes through here, or the boss's own Change button.
  const f = get(db, 'SELECT id, number FROM floors WHERE number=?', floorArg());
  if (!f) die('No floor with that number.');
  ensureLegalSchema(db);
  const docs = () => { try { return all(db, 'SELECT project, status, version, live_version, updated_at FROM legal_docs WHERE floor_id=? ORDER BY project', f.id); } catch { return []; } };
  const factsRow = () => { try { return get(db, 'SELECT * FROM legal_floor WHERE floor_id=?', f.id); } catch { return null; } };
  const valueOf = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  if (rest.includes('approve')) {
    const only = valueOf('--project');
    const r = factsRow();
    if (missingFacts({ legalName: r?.legal_name, region: r?.region, contact: r?.contact }).length) die('The three facts are not all in yet, so nothing can go up.');
    const waiting = docs().filter((d) => d.status === 'drafted' && (!only || d.project === only));
    if (!waiting.length) die('Nothing is waiting on that floor. A change of facts is redrafted on the Lawyer\'s next round (within 10 minutes).');
    const t = Date.now();
    for (const d of waiting) run(db, "UPDATE legal_docs SET status='approved', live_pages=pages, live_version=version, approved_at=?, updated_at=? WHERE floor_id=? AND project=? AND version=? AND status='drafted'", t, t, f.id, d.project, d.version);
    console.log(JSON.stringify({ floor: f.number, approved: waiting.map((d) => ({ project: d.project, version: d.version })) }));
  } else {
    const change = {};
    if (rest.includes('--contact')) change.contact = readFileSync(0, 'utf8').trim();
    if (valueOf('--name') !== undefined) change.legalName = valueOf('--name');
    if (valueOf('--region') !== undefined) change.region = valueOf('--region');
    if (Object.keys(change).length) {
      const r = factsRow();
      const facts = cleanFacts({ legalName: r?.legal_name, region: r?.region, contact: r?.contact, ...change });
      for (const k of Object.keys(change)) if (!facts[k]) die(`--${k === 'legalName' ? 'name' : k} can't be empty (up to ${FACT_LIMITS[k]} characters).`);
      const t = Date.now();
      run(db, `INSERT INTO legal_floor (floor_id,legal_name,region,contact,asked_at,answered_at,updated_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(floor_id) DO UPDATE SET legal_name=excluded.legal_name, region=excluded.region, contact=excluded.contact, answered_at=excluded.answered_at, updated_at=excluded.updated_at`,
      f.id, facts.legalName, facts.region, facts.contact, t, t, t);
    }
    const r = factsRow();
    console.log(JSON.stringify({ floor: f.number, changed: Object.keys(change), facts: { legalName: r?.legal_name || '', region: r?.region || '', contact: maskAddress(r?.contact) || (r?.contact ? '(set, not an email address)' : '') },
      pages: docs().map((d) => ({ project: d.project, status: d.status, version: d.version, liveVersion: d.live_version })) }));
  }
} else if (cmd === 'plan') {
  const f = get(db, 'SELECT id, number, name FROM floors WHERE number=?', floorArg());
  if (!f) die('No floor with that number.');
  const want = rest.find((x) => x === 'on' || x === 'off');
  if (want) setFloorPlans(db, f.id, want === 'on');
  if (rest.includes('--draft-now')) { if (floorOff(db, f.id)) die(`Floor ${f.number} is out of weekly plans; turn it on first.`); askDraftNow(db, f.id); }
  const p = currentPlan(db, f.id);
  console.log(JSON.stringify({ floor: f.number, weeklyPlans: floorOff(db, f.id) ? 'off' : 'on', draftAsked: rest.includes('--draft-now') || undefined, plan: p ? planView(db, p, { estimates: false }) : null }, null, 2));
} else if (cmd === 'fable') {
  const i = rest.indexOf('--task'); const id = Number(i >= 0 ? rest[i + 1] : NaN);
  const want = rest.find((x) => x === 'on' || x === 'off');
  const t = Number.isInteger(id) ? get(db, 'SELECT id, status, title, floor_id FROM tasks WHERE id=?', id) : null;
  if (!t || !want) die('Give --task N and on or off.');
  run(db, 'UPDATE tasks SET fable_ok=? WHERE id=?', want === 'on' ? 1 : 0, id);
  // A job that hasn't started has its tier decided again when it does.
  if (t.status === 'todo') run(db, "UPDATE tasks SET model_tier='', tier=NULL WHERE id=? AND transcript='' AND cost_usd=0", id);
  console.log(JSON.stringify({ task: id, fable: want, applies: t.status === 'todo' ? 'when it starts' : 'only if it starts again' }));
} else if (cmd === 'tiers') {
  const since = sinceArg('7d');
  const fl = rest.indexOf('--floor') >= 0 ? get(db, 'SELECT id FROM floors WHERE number=?', Number(rest[rest.indexOf('--floor') + 1]))?.id : null;
  const rows = all(db, `SELECT COALESCE(tier,-1) tier, COUNT(*) n, ROUND(SUM(cost_usd),4) usd FROM tasks WHERE created_at>=? ${fl ? 'AND floor_id=?' : ''} GROUP BY COALESCE(tier,-1) ORDER BY 1`, since, ...(fl ? [fl] : []));
  const t3 = all(db, `SELECT t.id, f.number, t.title, t.tier_why, ROUND(t.cost_usd,4) usd, t.cap_usd FROM tasks t JOIN floors f ON f.id=t.floor_id WHERE t.tier=3 AND t.tier_at>=? ${fl ? 'AND t.floor_id=?' : ''} ORDER BY t.id`, since, ...(fl ? [fl] : []));
  console.log(JSON.stringify({ byTier: rows.map((r) => ({ tier: r.tier < 0 ? 'not started or before tiers' : r.tier, tasks: r.n, usd: r.usd })), tier3: t3.map((x) => ({ task: x.id, floor: x.number, why: x.tier_why, usd: x.usd, cap: x.cap_usd })) }, null, 2));
} else if (cmd === 'denied') {
  const rows = deniedListing(db, { since: sinceArg('7d') });
  console.log(rest.includes('--json') ? JSON.stringify(rows, null, 2) : deniedListingText(rows));
} else if (cmd === 'alerts') {
  const list = alertLog(db, { since: sinceArg('7d') });
  console.log(rest.includes('--json') ? JSON.stringify(list, null, 2) : list.length ? list.map((a) => `${a.at}  [${a.kind}, ${a.status}]\n${a.text}\n`).join('\n') : 'Nothing reached the owner.');
} else if (cmd === 'digest') {
  const fence = newFence();
  console.log(`${fence.notice}\n\n${digestText(digestFacts(db, cfg, Date.now(), { budget: createBudget(db, cfg, Date.now, loadModels().floorLimits) }), fence)}`);
} else if (cmd === 'freeze') {
  const want = rest.find((x) => ['on', 'off', 'auto'].includes(x));
  if (want) setNightFreeze(db, want);
  const set = get(db, "SELECT value FROM settings WHERE key='night_freeze'")?.value || 'auto';
  console.log(JSON.stringify({ setting: set, env: cfg.nightFreeze ? 'on' : 'off', window: `${cfg.nightFreezeFrom} to ${cfg.nightFreezeTo} ${cfg.nightFreezeTz}`, frozenNow: nightFrozen(db, cfg) }));
} else if (cmd === 'budget') {
  // Read from the database and this process's own BUDGET_ settings, so it needs the same environment as the server. It prints no key.
  const report = budgetReport(db, cfg);
  console.log(rest.includes('--json') ? JSON.stringify(report, null, 2) : budgetReportText(report));
} else if (cmd === 'purchases') {
  const sub = rest[0];
  const valueOf = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  if (sub === 'list') {
    const listing = purchaseListing(db);
    console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : purchaseListingText(listing));
  } else if (sub === 'mark') {
    const id = Number(valueOf('--id')); const status = valueOf('--status');
    if (!Number.isSafeInteger(id) || id <= 0) die('--id must be a request number from "purchases list".');
    if (status !== 'bought' && status !== 'rejected') die('--status must be bought or rejected.');
    try { decidePurchase(db, id, status, valueOf('--note') ?? ''); } catch (e) { if (e instanceof PurchaseError) die(e.message); throw e; }
    console.log(`Marked #${id} ${status}. The floor hears on the server's next tick.`);
  } else usage();
} else if (cmd === 'runner') {
  ensureServerSchema(db);
  if (!runnerConfigured(cfg)) die('No runner socket or token here. Run this in the theoffice container, once office-runner is installed.');
  const runner = createRunnerClient(cfg);
  const ownerOf = (label) => get(db, 'SELECT s.project, s.status, f.number FROM server_apps s LEFT JOIN floors f ON f.id=s.floor_id WHERE s.label=?', label);
  try {
    const [sub, label] = rest;
    if (sub === 'status') {
      const h = await runner.health(), { apps } = await runner.list();
      const rows = apps.map((a) => { const o = ownerOf(a.label); return { label: a.label, status: a.status, tier: a.tier, floor: o?.number ?? null, project: o?.project ?? null, build: a.build?.status ?? null, jobs: (a.cron || []).length, known: !!o }; });
      if (rest.includes('--json')) console.log(JSON.stringify({ health: h, apps: rows }, null, 2));
      else {
        console.log(`runner: ${h.apps} of ${h.maxApps} slots used (${h.browserApps} of ${h.maxBrowserApps} browser), kill switch ${h.killed ? 'ON' : 'off'}`);
        for (const r of rows) console.log(`${r.label}  ${r.status}  ${r.tier}  ${r.known ? `floor ${r.floor ?? '?'} ${r.project}` : 'not one of the Office\'s'}  build: ${r.build ?? 'none'}  jobs: ${r.jobs}`);
        if (!rows.length) console.log('No servers.');
      }
    } else if (sub === 'stop' && label) { await runner.stop(label); console.log(`${label} stopped. It keeps its slot.`); }
    else if (sub === 'remove' && label) {
      await runner.remove(label).catch((e) => { if (e.status !== 404) throw e; });
      run(db, "UPDATE server_apps SET status='removed', building=0, token_hash=NULL, env_ok=0, updated_at=? WHERE label=?", Date.now(), label);
      console.log(`${label} removed. Its slot is free and its token no longer works.`);
    } else if (sub === 'kill-all') { const r = await runner.killAll(); console.log(`Kill switch on: ${r.killed} containers stopped. New starts are refused until "runner release".`); }
    else if (sub === 'release') { await runner.release(); console.log('Kill switch off: servers can start again.'); }
    else usage();
  } catch (e) { die(`runner: ${String(e?.message || e).slice(0, 300)}`); }
} else if (cmd === 'ads') {
  // Needs the server's environment (GOOGLE_ADS_*, AD_MONTHLY_CAP_USD), so run it in the container. It prints no token.
  const api = googleAdsFromConfig(cfg);
  try {
    if (rest[0] === 'list') {
      const listing = await adsListing({ db, cfg, api });
      console.log(rest.includes('--json') ? JSON.stringify(listing, null, 2) : adsListingText(listing));
    } else if (rest[0] === 'pause-all') {
      if (!api) die('Google Ads is not set up on this server (GOOGLE_ADS_* settings), so there is nothing to pause.');
      console.log((await pauseAll({ db, api })).line);
    } else if (rest[0] === 'resume') {
      ensureAdSpend(db);
      console.log(resumeAds(db) ? 'ads resume: new paid campaigns can start again. Paused campaigns stay paused.' : 'ads resume: there was no stop to lift.');
    } else usage();
  } catch (e) { die(`Google Ads: ${scrub(e?.message || e, cfg)}`); }
} else if (cmd === 'mail') {
  // Reads and writes the database only; the server sees a pause or a suppression on its next send. It prints no key or secret.
  ensureMailSchema(db);
  const sub = rest[0];
  const fl = rest.indexOf('--floor') >= 0 ? Number(rest[rest.indexOf('--floor') + 1]) : null;
  const floorRow = () => { const f = get(db, 'SELECT id, number, name FROM floors WHERE number=?', fl); if (!f) die(`There is no floor ${fl}.`); return f; };
  if (sub === 'status') {
    const s = mailStatus(db, cfg);
    console.log(rest.includes('--json') ? JSON.stringify(s, null, 2) : mailStatusText(s));
  } else if (sub === 'pause' || sub === 'resume') {
    const on = sub === 'pause';
    if (fl !== null) { const f = floorRow(); setFloorPause(db, f.id, on, 'building manager'); console.log(`Email sending ${on ? 'paused' : 'back on'} for floor ${f.number} ${f.name}.`); } else { setBuildingPause(db, on); console.log(`Email sending ${on ? 'paused' : 'back on'} for the whole building.`); }
  } else if (sub === 'form-alerts') {
    // A new entry in a site form, emailed to the boss's own address. On by default; the boss's address is shown masked.
    const f = floorRow(); const want = rest.find((x) => x === 'on' || x === 'off');
    if (want) setFormAlerts(db, f.id, want === 'on');
    const m = get(db, 'SELECT boss_email, form_alerts FROM mail_floor WHERE floor_id=?', f.id) || { boss_email: '', form_alerts: 1 };
    console.log(`Form-entry emails for floor ${f.number} ${f.name}: ${m.form_alerts ? 'on' : 'off'}. Boss email: ${m.boss_email ? maskAddress(m.boss_email) : 'not set, so none go out'}.`);
  } else if (sub === 'boss-email') {
    const f = floorRow();
    let raw = '';
    if (!rest.includes('--clear')) { try { raw = readFileSync(0, 'utf8').trim(); } catch { raw = ''; } if (!raw) die('Give the address on stdin, or --clear.'); }
    try { const kept = setBossEmail(db, f.id, raw, { mailDomain: cfg.mailDomain }); console.log(`Boss email for floor ${f.number} ${f.name}: ${kept ? maskAddress(kept) : 'cleared'}.`); } catch (e) { if (e instanceof MailError) die(e.message); throw e; }
  } else if (sub === 'suppress') {
    try { console.log(`${suppressAddress(db, rest[1], 'building manager')} will get no more email from the building.`); } catch (e) { if (e instanceof MailError) die(e.message); throw e; }
  } else usage();
} else if (cmd === 'daily') {
  // Works on the database file alone. A running server sees a pause, or a run asked for here, on its next tick.
  ensureDailySchema(db);
  const sub = rest[0];
  if (sub === 'status') {
    const s = dailyStatus(db, cfg);
    console.log(rest.includes('--json') ? JSON.stringify(s, null, 2) : dailyStatusText(s));
  } else if (sub === 'run') {
    const given = rest.indexOf('--floor') >= 0 ? rest[rest.indexOf('--floor') + 1] : rest[1];
    const n = Number(given);
    if (!Number.isInteger(n) || n < 1) die('Give a floor number.');
    const f = get(db, "SELECT id FROM floors WHERE number=? AND status!='killed'", n);
    if (!f) die(`Floor ${n} has no company on it.`);
    requestDailyRun(db, f.id);
    console.log(`Asked for a run on floor ${n}. The server starts it on its next tick, once the floor is free. A floor with no goal has its manager ask for one first.`);
  } else if (sub === 'pause' || sub === 'resume') {
    setDailyPaused(db, sub === 'pause');
    console.log(sub === 'pause' ? 'Daily runs paused across the building. A run under way finishes.' : 'Daily runs back on.');
  } else usage();
} else if (cmd === 'sales' || cmd === 'referrals' || cmd === 'traffic' || cmd === 'trackers') {
  // Sales and traffic trackers (server/trackers.js, docs/TRACKERS.md). Works on the database file; the floor page shows it on its next load.
  ensureTrackerSchema(db);
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  const floorOpt = () => { const v = opt('--floor'); const f = floorFor(db, v); if (!f) die(v ? `No floor ${v}.` : 'Give --floor N or --floor SLUG.'); return f; };
  const out = (obj, text) => console.log(rest.includes('--json') ? JSON.stringify(obj, null, 2) : text);
  const sub = cmd === 'trackers' ? 'all' : rest[0];
  try {
    if (cmd === 'sales' && sub === 'add') {
      const f = floorOpt();
      const sale = addSale(db, f.id, { amountUsd: opt('--amount'), qty: opt('--qty') ?? 1, note: opt('--note') || '', date: opt('--date') || '' });
      const v = trackersView(db, f.id);
      out({ floor: f.number, sale, today: v.sales.today, all: v.sales.all }, `Logged sale #${sale.id} on floor ${f.number} (${f.slug}): $${(sale.amountCents / 100).toFixed(2)} x${sale.qty} on ${sale.day}${sale.note ? ` "${sale.note}"` : ''}.\nToday: ${v.sales.today.count} sold, $${(v.sales.today.cents / 100).toFixed(2)}. All time: ${v.sales.all.count} sold, $${(v.sales.all.cents / 100).toFixed(2)}.`);
    } else if (cmd === 'sales' && sub === 'list') {
      const f = floorOpt(); const lim = Number(opt('--limit')) || 20;
      const entries = listSales(db, f.id, { limit: lim });
      out({ floor: f.number, ...trackersView(db, f.id).sales, entries }, `${trackersText(f, trackersView(db, f.id), { traffic: false })}\n  entries (newest first, undone marked):\n${entries.map((r) => `    #${r.id} ${r.day} $${(r.amountCents / 100).toFixed(2)} x${r.qty} ${r.note}${r.undoneAt ? '  [undone]' : ''}`).join('\n') || '    none'}`);
    } else if (cmd === 'sales' && sub === 'undo') {
      const id = Number(opt('--id')); if (!Number.isInteger(id)) die('Give --id N (from sales list).');
      const f = opt('--floor') ? floorOpt() : null;
      const sale = undoSale(db, id, { floorId: f?.id || null });
      out({ undone: sale }, `Undid sale #${sale.id} ($${(sale.amountCents / 100).toFixed(2)} on ${sale.day}). It no longer counts in the totals.`);
    } else if (cmd === 'referrals' && (sub === 'set' || sub === 'add')) {
      const f = floorOpt();
      const e = sub === 'set' ? setReferrals(db, f.id, { count: opt('--count'), note: opt('--note') || '' }) : addReferrals(db, f.id, { n: opt('--n') ?? 1, note: opt('--note') || '' });
      out({ floor: f.number, entry: e, referrals: referralsView(db, f.id) }, `Referrals on floor ${f.number} (${f.slug}): ${e.ytd} YTD (${e.year})${sub === 'add' ? `, ${e.delta > 0 ? '+' : ''}${e.delta}` : ` (set; ${e.delta >= 0 ? '+' : ''}${e.delta})`}. Ledger #${e.id}.`);
    } else if (cmd === 'referrals' && (sub === 'show' || !sub || sub.startsWith('--'))) {
      const f = floorOpt(); const v = referralsView(db, f.id); const entries = listReferrals(db, f.id, { limit: Number(opt('--limit')) || 20 });
      out({ floor: f.number, referrals: v, entries }, `Floor ${f.number} (${f.slug}): Referrals ${v.ytd} YTD (${v.year})\n  ledger (newest first):\n${entries.map((r) => `    #${r.id} ${new Date(r.at).toISOString().slice(0, 10)} ${r.kind} ${r.delta >= 0 ? '+' : ''}${r.delta} -> ${r.ytd} (${r.year})${r.note ? `  ${r.note}` : ''}`).join('\n') || '    none'}`);
    } else if (cmd === 'traffic' && sub === 'set') {
      const f = floorOpt(); const date = opt('--date');
      if (rest.includes('--clear')) { const n = clearTrafficDay(db, f.id, date); console.log(n ? `Cleared the hand-entered figure for ${date} on floor ${f.number}.` : `No hand-entered figure for ${date} on floor ${f.number}.`); }
      else { const r = setTrafficDay(db, f.id, { date, visits: opt('--visits'), pageviews: opt('--pageviews') ?? null }); out({ floor: f.number, set: r }, `Floor ${f.number} ${r.day}: ${r.visits} visitors${r.pageviews === null ? '' : `, ${r.pageviews} pageviews`} (by hand).`); }
    } else if (cmd === 'traffic' && sub === 'offset') {
      const f = floorOpt();
      if (rest.includes('--off')) { setTrafficOffset(db, f.id, { perDay: null }); console.log(`Test offset off for floor ${f.number}: the card shows the real numbers again.`); }
      else if (opt('--per-day') !== undefined) { const o = setTrafficOffset(db, f.id, { perDay: opt('--per-day'), from: opt('--from') }); console.log(`Test offset on for floor ${f.number}: +${o.perDay} visitors (and pageviews) a day from ${o.from}. Real rows are untouched; --off removes it.`); }
      else { const o = trafficOffset(db, f.id); console.log(o ? `Floor ${f.number}: +${o.perDay} a day from ${o.from}.` : `Floor ${f.number}: no test offset.`); }
    } else if (cmd === 'traffic' && (sub === 'show' || !sub || sub.startsWith('--'))) {
      const f = floorOpt(); const v = trackersView(db, f.id);
      out({ floor: f.number, traffic: v.traffic }, trackersText(f, v, { sales: false }));
    } else if (sub === 'all') {
      const floors = all(db, "SELECT id, number, slug, name FROM floors WHERE status!='killed' ORDER BY number");
      const list = floors.map((f) => ({ f, v: trackersView(db, f.id) }));
      out(list.map(({ f, v }) => ({ floor: f.number, slug: f.slug, ...v })), list.map(({ f, v }) => trackersText(f, v)).join('\n\n'));
    } else usage();
  } catch (e) { if (e instanceof TrackerError) die(e.message); throw e; }
} else usage();
db.close();
