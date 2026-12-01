import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

// No SDK import or execution: exercise our shipped handler at the supported plugin API boundary.
async function hook() {
  const config = JSON.parse(await readFile(new URL('./openclaw.json', import.meta.url)));
  const name = 'tallis-cron-delivery';
  assert.equal(config.plugins.entries[name]?.enabled, true, 'managed config must enable the delivery policy before cron.add');
  assert.ok(config.plugins.allow.includes(name));
  assert.ok(config.plugins.load.paths.includes('/opt/tallis/cell/openclaw/cron-delivery'));
  const manifest = JSON.parse(await readFile(new URL('./cron-delivery/openclaw.plugin.json', import.meta.url)));
  assert.equal(manifest.id, name);
  const plugin = (await import('./cron-delivery/index.mjs')).default;
  const registrations = [];
  plugin.register({ on: (...args) => registrations.push(args) });
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0][0], 'before_tool_call');
  return registrations[0][1];
}
// The gateway selects startup plugins before loading modules. Permission alone does not select this hook.
test('the shipped cron hook declares eager gateway startup admission', async () => {
  const manifest = JSON.parse(await readFile(new URL('./cron-delivery/openclaw.plugin.json', import.meta.url)));
  assert.equal(manifest.activation?.onStartup, true, 'the pre-add hook must be selected before any first run');
});

const isolated = () => ({ sessionTarget: 'isolated', wakeMode: 'now', delivery: { mode: 'announce' },
  payload: { kind: 'agentTurn', message: 'Check the two plants.' },
  schedule: { kind: 'cron', expr: '0 8 * * *', tz: 'Europe/Madrid' } });

test('an isolated job with no channel is stored with no runtime delivery before its immediate first run', async () => {
  const before = await hook(), params = { action: 'add', job: isolated(), contextMessages: 3 };
  const original = structuredClone(params);
  const result = await before({ toolName: 'cron', params });
  assert.deepEqual(result.params, { ...original, job: { ...original.job, delivery: { mode: 'none' } } });
  assert.deepEqual(params, original, 'do not mutate the hook input');
});

test('an omitted delivery uses the same isolated policy, while the SDK current-session default stays alone', async () => {
  const before = await hook(), job = isolated(); delete job.delivery;
  assert.equal((await before({ toolName: 'cron', params: { action: 'add', job } })).params.job.delivery.mode, 'none');
  delete job.sessionTarget;
  assert.equal(await before({ toolName: 'cron', params: { action: 'add', job } }), undefined);
});

test('SDK-accepted flat and inferred agent-turn add forms cannot bypass delivery prevention', async () => {
  const before = await hook(), padded = isolated();
  padded['sessionTarget '] = padded.sessionTarget; delete padded.sessionTarget;
  for (const params of [
    { action: 'add', ...isolated() },
    { action: 'add', job: { data: isolated() } },
    { action: 'add', job: padded },
    { action: 'add', job: { ...isolated(), payload: { message: 'Check the two plants.' } } },
    { action: 'add', ...isolated(), payload: undefined, message: 'Check the two plants.' },
    { action: 'add', job: { ...isolated(), payload: undefined, namePayload: { message: 'Check the two plants.' } } },
  ]) {
    const original = structuredClone(params), result = await before({ toolName: 'cron', params });
    assert.ok(result, 'accepted isolated agent-turn form needs the same policy');
    const value = params.job ? result.params.job : result.params;
    assert.equal((value.data ?? value).delivery.mode, 'none');
    assert.deepEqual(params, original);
  }
});

test('the native cron delivery policy preserves other tools, actions, targets and explicit destinations', async () => {
  const before = await hook();
  for (const event of [
    { toolName: 'browser', params: { action: 'add', job: isolated() } },
    { toolName: 'cron', params: { action: 'run', job: isolated() } },
    { toolName: 'cron', params: { action: 'update', patch: isolated() } },
    ...['current', 'main', 'session:other'].map(sessionTarget => ({ toolName: 'cron', params: { action: 'add', job: { ...isolated(), sessionTarget } } })),
    ...[{ mode: 'none' }, { mode: 'webhook', to: 'https://fixture.invalid/result' },
      { mode: 'announce', channel: 'fixture' }, { mode: 'announce', to: 'fixture-recipient' },
      { mode: 'announce', accountId: 'fixture-account' }, { mode: 'announce', threadId: 0 }]
      .map(delivery => ({ toolName: 'cron', params: { action: 'add', job: { ...isolated(), delivery } } })),
    { toolName: 'cron', params: { action: 'add', job: { ...isolated(), payload: { kind: 'systemEvent', text: 'Reminder' } } } },
    { toolName: 'cron', params: { action: 'add', job: { ...isolated(), 'sessionTarget ': 'current' } } },
    { toolName: 'cron', params: { action: 'add', job: { ...isolated(), payload: { kind: 'script', script: 'return 1;' } } } },
    { toolName: 'cron', params: { action: 'add', job: { ...isolated(), payload: { script: 'return 1;', message: 'not an agent turn' } } } },
    { toolName: 'cron', params: null },
  ]) {
    const original = structuredClone(event);
    assert.equal(await before(event), undefined, JSON.stringify(event));
    assert.deepEqual(event, original);
  }
});

// The installed SDK factory uses automations; cron is its permanently supported alias.
test('the actual canonical automations name receives the same pre-add policy as cron', async () => {
  const before = await hook();
  const result = await before({ toolName: 'automations', params: { action: 'add', job: isolated() } });
  assert.equal(result?.params.job.delivery.mode, 'none');
});

test('an empty job wrapper keeps the SDK flat-add recovery and receives no-channel delivery', async () => {
  const before = await hook(), params = { action: 'add', job: {}, ...isolated() };
  const original = structuredClone(params);
  const result = await before({ toolName: 'automations', params });
  assert.equal(result?.params.delivery.mode, 'none');
  assert.deepEqual(params, original);
});
