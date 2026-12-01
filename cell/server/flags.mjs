








export const FLAG = /^[a-z][a-z0-9-]{0,31}$/;

/** The flags on for this cell: each name once, sorted. */
export function featureFlags(config) {
  const list = Array.isArray(config?.flags) ? config.flags : [];
  return [...new Set(list.filter((f) => typeof f === "string" && FLAG.test(f)))].sort();
}

/** Whether the feature `name` is on for this cell. */
export function flagOn(config, name) {
  if (typeof name !== "string" || !FLAG.test(name)) throw new Error(`not a flag name: ${String(name).slice(0, 40)}`);
  return featureFlags(config).includes(name);
}
