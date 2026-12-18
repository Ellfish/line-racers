/**
 * Colour palette — single source of truth (ART.md §3).
 * Every colour used anywhere in the game comes from here as a `PaletteId`; no inline hex at call sites.
 */
export const PALETTE = {
  background: '#000000',
  groundA: '#0a0a0c',
  groundB: '#0e0e11',
  asphaltA: '#2b2b31',
  asphaltB: '#26262c',
  curbRed: '#c62828',
  curbWhite: '#e6e6e6',
  dashWhite: '#f4f4f4',
  racerRed: '#e03c28',
  racerRedDark: '#8f1f16',
  black: '#17171a',
  white: '#f4f4f4',
  glass: '#a9d7e8',
  chrome: '#c9ccd1',
  yellow: '#f5c542',
  skyBlue: '#3fa7e0',
  leafGreen: '#58b849',
  racingBlue: '#2e6fdf',
  racingBlueDark: '#1c4a9e',
  papaya: '#ff7d2e',
  papayaDark: '#c6581a',
  rallyGreenDark: '#39762f',
  smokeGrey: '#8a8a90',
} as const

export type PaletteId = keyof typeof PALETTE

/** Fixed light-rig colours from ART.md §4 (not part of the voxel palette). */
export const LIGHT_COLORS = {
  hemisphereSky: '#e8ecf2',
  hemisphereGround: '#101014',
  directional: '#ffffff',
} as const
