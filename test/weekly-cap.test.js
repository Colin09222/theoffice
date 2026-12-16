// Each floor's weekly AI allowance (owner 2026-12-15): Claude and OpenRouter together, Monday 00:00 to Monday 00:00 New York time, $40 by default.
// At it the floor's work waits through the building-budget path, the boss hears once without a figure, and it starts again when the week turns.
import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, claim, until } from './helpers.js';
import { openDb, get, all, run } from '../server/db.js';
import { loadModels } from '../server/config.js';
import { createBudget } from '../server/budget.js';
import { weekStart } from '../server/spendcheck.js';
import { createMockClient } from '../server/mock.js';
import { WEEK_STOP_NOTICE } from '../server/engine.js';

// Only the weekly line is in play here: the lifetime stops and model switch points are moved out of the way.
const weeklyModels = (weeklyUsd = 40) => { const m = loadModels(); return { ...m, tiers: null, floorLimits: { ...m.floorLimits, claudeStopUsd: 100000, openrouterStopUsd: 100000, opusUntilUsd: 100000, weeklyUsd } }; };
const NO_OTHER_LIMITS = { floorDailyUsd: Infinity, globalDailyUsd: Infinity, taskMaxUsd: Infinity, budgetAnthropicUsd: 100000, budgetOpenrouterUsd: 100000 };
const spend = (db, floorId, provider, usd, when = Date.now()) => run(db, "INSERT INTO ledger (floor_id,day,agent_id,model,prompt_tokens,completion_tokens,cost_usd,created_at,kind,provider) VALUES (?,?,NULL,?,0,0,?,?,'model',?)", floorId, new Date(when).toISOString().slice(0, 10), provider === 'anthropic' ? 'claude-sonnet-5-5' : 'google/gemini-3.1-pro-preview', usd, when, provider);
const open = [];
after(async () => { for (const t of open) await t.close(); });

test('every floor gets $40 a week by default', () => { assert.equal(loadModels().floorLimits.weeklyUsd, 40); });

describe('the weekly allowance, on a fixed clock', () => {
  // Wednesday 2026-12-16 15:00 New York (20:00 UTC). The week began Monday 2026-12-14 00:00 New York = 05:00 UTC.
  const WED = Date.UTC(2026, 11, 16, 20, 0, 0);
  const MON = Date.UTC(2026, 11, 14, 5, 0, 0);
  const setup = (at = WED, limits = weeklyModels().floorLimits) => {
    const db = openDb(':memory:');
    let clock = at;
    const b = createBudget(db, { budgetAnthropicUsd: 100000, budgetOpenrouterUsd: 100000 }, () => clock, limits);
    return { db, b, setClock: (ms) => { clock = ms; } };
  };

  test('the week starts Monday 00:00 New York time, also across the clock change', () => {
    assert.equal(weekStart(WED), MON);
    assert.equal(weekStart(MON), MON, 'Monday midnight itself is the new week');
    assert.equal(weekStart(MON - 1), Date.UTC(2026, 11, 7, 5, 0, 0), 'a moment before is the week before');
    assert.equal(weekStart(Date.UTC(2026, 6, 15, 16, 0, 0)), Date.UTC(2026, 6, 13, 4, 0, 0), 'in summer New York is UTC-4');
  });

  test('Claude and OpenRouter count together, and the floor stops exactly at $40', () => {
    const { db, b } = setup();
    spend(db, 1, 'anthropic', 30, WED - 3600000);
    spend(db, 1, 'openrouter', 9.99, WED - 3600000);
    assert.equal(b.weekOut(1), false);
    assert.equal(b.out('anthropic', 1), false);
    assert.ok(Math.abs(b.room('anthropic', 1) - 0.01) < 1e-9, 'room is what is left of the week');
    spend(db, 1, 'openrouter', 0.01, WED - 60000);
    assert.equal(b.weekOut(1), true, 'stopped at $40');
    assert.equal(b.out('anthropic', 1), true, 'Claude work stops');
    assert.equal(b.out('openrouter', 1), true, 'and OpenRouter work');
    assert.ok(b.room('openrouter', 1) <= 1e-9);
    assert.equal(b.out('anthropic', 2), false, 'the floor next door is untouched');
    assert.equal(b.out('anthropic'), false, 'and so is the building');
    const s = b.floorStatus(1);
    assert.equal(s.weeklyUsd, 40); assert.equal(s.weekUsd, 40); assert.equal(s.weekOut, true);
  });

  test('last week does not count, domains do not count, and running work is held against the week', () => {
    const { db, b } = setup();
    spend(db, 1, 'anthropic', 500, MON - 1);
    run(db, "INSERT INTO ledger (floor_id,day,agent_id,model,prompt_tokens,completion_tokens,cost_usd,created_at,kind,provider) VALUES (1,'2026-12-16',NULL,'namecheap',0,0,50,?,'domain','')", WED - 1000);
    assert.equal(b.weekOut(1), false);
    assert.equal(b.floorStatus(1).weekUsd, 0);
    spend(db, 1, 'anthropic', 25, MON);
    const id = b.hold('openrouter', { floorId: 1, usd: 10 });
    assert.equal(b.room('anthropic', 1), 5, 'a session holding $10 leaves $5 of the week');
    b.release(id);
    assert.equal(b.room('anthropic', 1), 15);
  });

  test('the week turning starts the floor again', () => {
    const { db, b, setClock } = setup();
    spend(db, 1, 'anthropic', 41, WED - 1000);
    assert.equal(b.weekOut(1), true);
    setClock(Date.UTC(2026, 11, 21, 4, 59, 59));
    assert.equal(b.weekOut(1), true, 'still out at 23:59:59 on Sunday night');
    setClock(Date.UTC(2026, 11, 21, 5, 0, 0));
    assert.equal(b.weekOut(1), false, 'back at Monday 00:00 New York');
    assert.equal(b.out('anthropic', 1), false);
  });

  test('floor-limit can raise one floor, take its weekly stop away, and --clear puts the default back', () => {
    const { db, b } = setup();
    spend(db, 1, 'anthropic', 45, WED - 1000);
    spend(db, 2, 'anthropic', 45, WED - 1000);
    b.setFloorOverride(1, { weeklyUsd: 60 });
    assert.equal(b.weekOut(1), false, 'raised to $60');
    assert.equal(b.weekOut(2), true, 'only that floor');
    assert.equal(b.floorStatus(1).weeklyUsd, 60);
    b.setFloorOverride(1, { weeklyUsd: 'off' });
    assert.equal(b.weekOut(1), false); assert.equal(b.floorStatus(1).weeklyUsd, null);
    b.setFloorOverride(1, { claudeStopUsd: 200 });
    assert.equal(b.floorStatus(1).weeklyUsd, null, 'a later top-up keeps it');
    b.setFloorOverride(1, null);
    assert.equal(b.weekOut(1), true, 'back to $40');
  });

  test('without a weeklyUsd (or with no floor allowance at all) there is no weekly stop', () => {
    const { db, b } = setup(WED, { ...weeklyModels().floorLimits, weeklyUsd: undefined });
    spend(db, 1, 'anthropic', 999, WED - 1000);
    assert.equal(b.weekOut(1), false);
    const db2 = openDb(':memory:');
    const b2 = createBudget(db2, { budgetAnthropicUsd: 100000, budgetOpenrouterUsd: 100000 }, () => WED, null);
    spend(db2, 1, 'anthropic', 999, WED - 1000);
    assert.equal(b2.weekOut(1), false);
  });
});

describe('a floor at its weekly allowance', () => {
  test('waits through the building-budget path, tells the boss once with no figure, and starts again when the week turns', async () => {
    const seen = [];
    const inner = createMockClient({ mockDelayMs: 2 });
    const llm = { ...inner, chat(x) { seen.push(x.meta?.kind); return inner.chat(x); } };
    const t = await boot({ peopleTalk: false, ...NO_OTHER_LIMITS }, { models: weeklyModels(), llm });
    open.push(t);
    t.app.engine.runManager = async () => {};
    const c = await claim(t, 'Weekly Co');
    const f = get(t.db, 'SELECT * FROM floors WHERE slug=?', c.slug);
    spend(t.db, f.id, 'anthropic', 25);
    spend(t.db, f.id, 'openrouter', 15);
    const mgr = get(t.db, "SELECT * FROM agents WHERE floor_id=? AND role='manager'", f.id);
    const { id } = t.app.engine.assignTask(f, mgr, { to: 'researcher', title: 'A small job', brief: 'Write a note.', plan: '', project: 'things', private: false, dependsOn: [] });
    t.app.engine.kick();
    await until(() => get(t.db, 'SELECT budget_out b FROM floors WHERE id=?', f.id).b !== '', { what: 'the floor to stop' });
    assert.equal(get(t.db, 'SELECT status FROM tasks WHERE id=?', id).status, 'todo', 'the job waits');
    assert.equal(seen.filter((k) => k === 'staff').length, 0, 'and no model was called for it');
    const notices = () => all(t.db, "SELECT text FROM messages WHERE floor_id=? AND role='budget' ORDER BY id", f.id).map((m) => m.text);
    await until(() => notices().length === 1, { what: 'the boss to hear' });
    assert.equal(notices()[0], WEEK_STOP_NOTICE);
    assert.match(notices()[0], /this week's AI allowance/); assert.match(notices()[0], /Monday/);
    assert.ok(!/\$|\d/.test(notices()[0]), 'no figure');
    // The boss writes in while stopped: told when it starts again, not that the building manager is sorting it out.
    t.app.engine.bossMessage(f, 'Can you also add a contact page?');
    assert.match(notices().at(-1), /on Monday/);
    // The week turns: last week's spend no longer counts.
    run(t.db, 'UPDATE ledger SET created_at=created_at-8*86400000 WHERE floor_id=?', f.id);
    await until(() => get(t.db, 'SELECT budget_out b FROM floors WHERE id=?', f.id).b === '', { what: 'the floor to start again' });
    await until(() => get(t.db, 'SELECT status FROM tasks WHERE id=?', id).status !== 'todo', { what: 'the job to start' });
    assert.match(notices().at(-1), /back at work/);
  });
});
