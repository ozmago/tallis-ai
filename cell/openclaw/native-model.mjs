// Per-cell native model (decision 104; CellConfig.nativeModel, nativeThinking): the OpenClaw primary model and thinking
// default one cell runs. Every choice keeps the shipped route params (provider Azure only, no fallbacks, zero data
// retention); only the model entry and the thinking default change. With neither set, the shipped openclaw.json is used
// as it is, byte for byte, unless the cell has a non-UTC time zone. A model/thinking value outside these lists is refused.
import { nativeTimeZone } from './native-time-zone.mjs';
export const NATIVE_MODELS = {
  "openai/gpt-5.6-sol": { name: "GPT-5.6 Sol", contextWindow: 400000, maxTokens: 32768 },   // as shipped
  // OpenRouter's Azure endpoint for the model (api/v1/models/openai/gpt-6.1-sol/endpoints, read 2026-11-07).
  "openai/gpt-6.1-sol": { name: "GPT-6.1 Sol", contextWindow: 1050000, maxTokens: 128000 },
};
export const NATIVE_THINKING = ["low", "medium", "high"];

export function checkNativeChoice({ model, thinking } = {}) {
  if (model !== undefined && !Object.hasOwn(NATIVE_MODELS, model)) throw new Error(`nativeModel must be one of ${Object.keys(NATIVE_MODELS).join(", ")}, or unset`);
  if (thinking !== undefined && !NATIVE_THINKING.includes(thinking)) throw new Error(`nativeThinking must be one of ${NATIVE_THINKING.join(", ")}, or unset`);
  return { model, thinking };
}

// shipped: the image's openclaw.json (a Buffer or a string). The result is what the runtime reads.
export function nativeConfig(shipped, choice = {}) {
  const { model, thinking } = checkNativeChoice(choice);
  const timeZone = nativeTimeZone(choice.timeZone);
  if (model === undefined && thinking === undefined && timeZone === 'UTC') return shipped;
  const config = JSON.parse(String(shipped));
  const defaults = config.agents.defaults;
  defaults.userTimezone = timeZone;
  if (model !== undefined) {
    const params = defaults.models[defaults.model.primary];
    const [entry] = config.models.providers.openrouter.models;
    if (!params || !entry) throw new Error("the shipped config has no primary model entry to replace");
    defaults.model.primary = `openrouter/${model}`;
    defaults.models = { [`openrouter/${model}`]: params };
    config.models.providers.openrouter.models = [{ ...entry, id: model, ...NATIVE_MODELS[model], reasoning: true }];
  }
  if (thinking !== undefined) defaults.thinkingDefault = thinking;
  return `${JSON.stringify(config, null, 2)}\n`;
}
