const PREFIX = 'csdm.';

export function load(key, fallback) {
  try {
    const value = localStorage.getItem(PREFIX + key);
    return value === null ? structuredClone(fallback) : { ...structuredClone(fallback), ...JSON.parse(value) };
  } catch {
    return structuredClone(fallback);
  }
}

export function save(key, value) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); }
  catch (error) { console.warn(`Could not persist ${key}`, error); }
}
