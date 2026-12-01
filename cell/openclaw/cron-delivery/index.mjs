import { needsCronChatDelivery } from '../cron-delivery.mjs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const present = value => typeof value === 'string' && value.trim().length > 0;
// The pinned tool accepts flat adds, job/data wrappers, padded job keys and inferred payload kinds.
// Project only the fields this delivery policy needs; leave all scheduling/validation to the SDK.
function field(value, name) {
  const keys = Object.keys(value).filter(key => key.trim() === name);
  if (keys.length > 1) throw new Error('Ambiguous cron field'); // Preserve the SDK's rejection.
  return { key: keys[0] ?? name, value: value[keys[0]] };
}
function rewrite(input, nested) {
  const wrapper = nested ? (record(input.data) ? 'data' : record(input.job) ? 'job' : null) : null;
  const job = wrapper ? input[wrapper] : input;
  const get = name => field(job, name).value;
  const rawPayload = get('payload'), namedPayload = get('namePayload');
  const payload = { ...(record(rawPayload) ? rawPayload : record(namedPayload) ? namedPayload : {}) };
  for (const key of ['message', 'text', 'script', 'model', 'thinking', 'timeoutSeconds', 'lightContext', 'allowUnsafeExternalContent', 'fallbacks']) {
    const value = get(key); if (value !== undefined) payload[key] = value;
  }
  const kinds = ['agentTurn', 'systemEvent', 'script', 'command'];
  let kind = payload.kind;
  if (!kinds.includes(kind) && kinds.includes(get('kind'))) kind = get('kind');
  if (!kinds.includes(kind)) {
    if (present(payload.script)) kind = 'script';
    else if (present(payload.message) || present(payload.model) || payload.model === null || present(payload.thinking)
      || typeof payload.timeoutSeconds === 'number' && present(payload.text) || typeof payload.lightContext === 'boolean'
      || typeof payload.allowUnsafeExternalContent === 'boolean' || payload.fallbacks === null
      || Array.isArray(payload.fallbacks) && payload.fallbacks.every(value => typeof value === 'string')) kind = 'agentTurn';
  }
  const delivery = field(job, 'delivery'), original = delivery.value;
  if (!needsCronChatDelivery({ sessionTarget: get('sessionTarget'), payload: { kind },
    delivery: record(original) ? { ...original, mode: original.mode ?? undefined } : original })) return;
  const next = { ...job, [delivery.key]: { ...original, mode: 'none' } };
  return wrapper ? { ...input, [wrapper]: next } : next;
}

export default {
  id: 'tallis-cron-delivery',
  register(api) {
    api.on('before_tool_call', event => {
      if (!['automations', 'cron'].includes(event.toolName) || event.params?.action !== 'add') return;
      const { params } = event, nested = record(params.job) && Object.keys(params.job).length > 0;
      if (params.job != null && !record(params.job)) return;
      try {
        const next = rewrite(nested ? params.job : params, nested);
        if (next) return { params: nested ? { ...params, job: next } : next };
      } catch { /* Ambiguous inputs keep their existing SDK validation, never silently pick a field. */ }
    });
  },
};
