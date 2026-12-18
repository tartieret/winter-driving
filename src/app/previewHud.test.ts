import { describe, expect, it } from 'vitest';
import { formatGear, formatSpeed, pedalPct, steerBar } from './previewHud';

describe('preview HUD formatting', () => {
  it('shows the speed in whole km/h, never negative', () => {
    expect(formatSpeed(0, 'kmh')).toBe('0');
    expect(formatSpeed(10, 'kmh')).toBe('36');
    expect(formatSpeed(27.78, 'kmh')).toBe('100');
    expect(formatSpeed(-1, 'kmh')).toBe('0');
  });

  it('shows the speed in whole mph when chosen', () => {
    // 100 km/h = 62.14 mph; 26.8224 m/s = 60 mph exactly.
    expect(formatSpeed(27.78, 'mph')).toBe('62');
    expect(formatSpeed(26.8224, 'mph')).toBe('60');
    expect(formatSpeed(-1, 'mph')).toBe('0');
  });

  it('names neutral and reverse', () => {
    expect(formatGear(0)).toBe('N');
    expect(formatGear(-1)).toBe('R');
    expect(formatGear(3)).toBe('3');
  });

  it('grows the steering bar from the centre, to the left for a left steer (+)', () => {
    expect(steerBar(0)).toEqual({ leftPct: 50, widthPct: 0 });
    expect(steerBar(1)).toEqual({ leftPct: 0, widthPct: 50 });
    expect(steerBar(-0.5)).toEqual({ leftPct: 50, widthPct: 25 });
    expect(steerBar(-3)).toEqual({ leftPct: 50, widthPct: 50 });
  });

  it('clamps pedal bars to 0..100 %', () => {
    expect(pedalPct(0.25)).toBe(25);
    expect(pedalPct(2)).toBe(100);
    expect(pedalPct(-1)).toBe(0);
  });
});
