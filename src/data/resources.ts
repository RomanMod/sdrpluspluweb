import type { BandPlanData, ColorMapData, ThemeData } from '../types/sdr';

const colormapModules = import.meta.glob('../assets/colormaps/*.json', { eager: true }) as Record<
  string,
  { default: ColorMapData }
>;
const themeModules = import.meta.glob('../assets/themes/*.json', { eager: true }) as Record<
  string,
  { default: ThemeData }
>;
const bandplanModules = import.meta.glob('../assets/bandplans/*.json', { eager: true }) as Record<
  string,
  { default: BandPlanData }
>;

export const COLORMAPS: Record<string, ColorMapData> = {};
for (const mod of Object.values(colormapModules)) {
  const data = mod.default ?? (mod as unknown as ColorMapData);
  if (data?.name && Array.isArray(data.map)) {
    COLORMAPS[data.name] = data;
  }
}

export const COLORMAP_NAMES = Object.keys(COLORMAPS).sort((a, b) => a.localeCompare(b));

export const THEMES: Record<string, ThemeData> = {};
for (const mod of Object.values(themeModules)) {
  const data = mod.default ?? (mod as unknown as ThemeData);
  if (data?.name) {
    THEMES[data.name] = data;
  }
}

export const THEME_NAMES = Object.keys(THEMES).sort((a, b) => a.localeCompare(b));

export const BANDPLANS: Record<string, BandPlanData> = {};
for (const mod of Object.values(bandplanModules)) {
  const data = mod.default ?? (mod as unknown as BandPlanData);
  if (data?.name && Array.isArray(data.bands)) {
    BANDPLANS[data.name] = data;
  }
}

export const BANDPLAN_NAMES = Object.keys(BANDPLANS).sort((a, b) => a.localeCompare(b));

export const DEFAULT_BAND_COLORS: Record<string, string> = {
  amateur: '#FF3B30',
  aviation: '#34C759',
  broadcast: '#3B82F6',
  marine: '#06B6D4',
  military: '#FACC15',
  satellite: '#A855F7',
};

export function hexToRgbaTuple(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '').trim();
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const a = clean.length >= 8 ? parseInt(clean.slice(6, 8), 16) : 255;
  return [r, g, b, Number.isNaN(a) ? 255 : a];
}

export function imguiHexToCss(hex: string | undefined, fallback = '#ffffff'): string {
  if (!hex || !hex.startsWith('#')) return fallback;
  const [r, g, b, a] = hexToRgbaTuple(hex);
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

/**
 * Generates a 256-entry RGB lookup table using SDR++'s exact linear interpolation
 * from WaterFall::updatePalletteFromArray.
 */
export function buildColormapLUT(mapHexes: string[]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 3);
  if (!mapHexes || mapHexes.length === 0) {
    for (let i = 0; i < 256; i++) {
      lut[i * 3] = i;
      lut[i * 3 + 1] = i;
      lut[i * 3 + 2] = i;
    }
    return lut;
  }

  const parsed = mapHexes.map((h) => {
    const [r, g, b] = hexToRgbaTuple(h);
    return [r, g, b];
  });
  const colorCount = parsed.length;

  for (let i = 0; i < 256; i++) {
    const pos = (i / 256) * colorCount;
    const lowerId = Math.max(0, Math.min(colorCount - 1, Math.floor(pos)));
    const upperId = Math.max(0, Math.min(colorCount - 1, Math.ceil(pos)));
    const ratio = pos - lowerId;
    lut[i * 3] = Math.round(parsed[lowerId][0] * (1 - ratio) + parsed[upperId][0] * ratio);
    lut[i * 3 + 1] = Math.round(parsed[lowerId][1] * (1 - ratio) + parsed[upperId][1] * ratio);
    lut[i * 3 + 2] = Math.round(parsed[lowerId][2] * (1 - ratio) + parsed[upperId][2] * ratio);
  }
  return lut;
}
