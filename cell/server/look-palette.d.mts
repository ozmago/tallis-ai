// Types for look-palette.mjs, for the TypeScript that shares it (apps/signin's invite page).
export interface LookColor { readonly id: string; readonly hex: string; readonly onDark: string; readonly soft: string }
export interface LookMark { readonly id: string; readonly polygons: readonly (readonly [number, number])[][]; readonly path: string }
export const COLORS: readonly LookColor[];
export const MARKS: readonly LookMark[];
export function luminance(hex: string): number;
export function contrast(a: string, b: string): number;
export function defaultLook(customerId: string): { color: string; mark: string };
export function colorOf(id: string): LookColor | null;
export function markOf(id: string): LookMark | null;
