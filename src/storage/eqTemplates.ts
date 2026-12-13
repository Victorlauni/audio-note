import {
  EQ_PRESETS,
  cloneEqSettings,
  sanitizeEqSettings,
  type EqSettings,
} from '../audio/eqPresets';

export interface EqTemplate {
  id: string;
  name: string;
  isBuiltIn: boolean;
  settings: EqSettings;
}

const STORAGE_KEY = 'earlab-eq-templates-v1';

export function getDefaultEqTemplates(): EqTemplate[] {
  return EQ_PRESETS.map((p) => ({
    id: p.id,
    name: p.label,
    isBuiltIn: true,
    settings: cloneEqSettings(p.settings),
  }));
}

export function loadEqTemplates(): EqTemplate[] {
  try {
    if (typeof localStorage === 'undefined') {
      return getDefaultEqTemplates();
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return getDefaultEqTemplates();

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return getDefaultEqTemplates();
    }

    const sanitized: EqTemplate[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id.trim() : '';
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const settings = sanitizeEqSettings(obj.settings);
      settings.preset = id;
      sanitized.push({
        id,
        name,
        isBuiltIn: Boolean(obj.isBuiltIn),
        settings,
      });
    }

    return sanitized.length > 0 ? sanitized : getDefaultEqTemplates();
  } catch {
    return getDefaultEqTemplates();
  }
}

export function saveEqTemplates(templates: EqTemplate[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

export function createCustomTemplate(name: string, settings: EqSettings): EqTemplate {
  const cleanName = name.trim() || 'Custom EQ';
  const id = `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const sanitized = cloneEqSettings(sanitizeEqSettings(settings));
  return {
    id,
    name: cleanName,
    isBuiltIn: false,
    settings: {
      ...sanitized,
      enabled: true,
      preset: id,
    },
  };
}

export function updateTemplateSettings(
  templates: EqTemplate[],
  id: string,
  settings: EqSettings,
): EqTemplate[] {
  const sanitized = cloneEqSettings(sanitizeEqSettings(settings));
  return templates.map((t) =>
    t.id === id
      ? {
          ...t,
          settings: {
            ...sanitized,
            preset: id,
            enabled: id === 'flat' ? sanitized.enabled : true,
          },
        }
      : t,
  );
}

export function deleteEqTemplate(templates: EqTemplate[], id: string): EqTemplate[] {
  if (id === 'flat') return templates;
  return templates.filter((t) => t.id !== id);
}

export function resetDefaultEqTemplates(existingTemplates?: EqTemplate[]): EqTemplate[] {
  const defaults = getDefaultEqTemplates();
  const customOnly = (existingTemplates ?? [])
    .filter((t) => !t.isBuiltIn)
    .map((t) => ({ ...t, settings: cloneEqSettings(t.settings) }));
  return [...defaults, ...customOnly];
}

export function eqSettingsEqual(a: EqSettings, b: EqSettings): boolean {
  if (a.hpfEnabled !== b.hpfEnabled || a.hpfFreq !== b.hpfFreq) return false;
  if (a.lpfEnabled !== b.lpfEnabled || a.lpfFreq !== b.lpfFreq) return false;
  if (a.bands.length !== b.bands.length) return false;
  for (let i = 0; i < a.bands.length; i++) {
    const ba = a.bands[i];
    const bb = b.bands[i];
    if (!ba || !bb) return false;
    if (
      ba.type !== bb.type ||
      ba.enabled !== bb.enabled ||
      Math.abs(ba.freq - bb.freq) > 0.5 ||
      Math.abs(ba.gain - bb.gain) > 0.01 ||
      Math.abs(ba.q - bb.q) > 0.01
    ) {
      return false;
    }
  }
  return true;
}
