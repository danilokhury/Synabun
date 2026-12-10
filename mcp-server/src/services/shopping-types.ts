import { z } from 'zod/v3';

const note = z.string().trim().min(1).max(2000);
export const publicUrl = z.string().url().max(4096).regex(/^https?:\/\//i);
export const countryCode = z.string().regex(/^[a-z]{2}$/i).transform(code => code.toUpperCase());
export const constraintsSchema = z.object({
  maxPrice: z.number().nonnegative().optional(), condition: z.enum(['new', 'used', 'any']).optional(),
  mustHave: z.array(note).max(32).optional(), deliverBy: z.string().max(80).optional(),
});
export const sourceSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/), name: note,
  kind: z.enum(['complaints', 'reviews', 'registry', 'blocklist', 'marketplace', 'price_compare', 'price_history', 'safety']),
  url: publicUrl, howToRead: note, weight: z.number().min(0).max(1), primary: z.boolean().optional(),
});
export const stages = ['country', 'profile', 'search', 'offer', 'store', 'rank', 'report'] as const;
const money = z.number().finite().nonnegative();
export const offerSchema = z.object({
  title: note, url: publicUrl, storeDomain: note, storeName: note, seller: note.nullable(), marketplace: note.nullable(),
  price: money, currency: z.string().regex(/^[A-Z]{3}$/), shipping: money.nullable(), total: money.nullable(),
  pixPrice: money.nullable(), installments: z.object({ count: z.number().int().positive(), amount: money, interestFree: z.boolean() }).nullable(),
  condition: z.enum(['new', 'used', 'refurbished', 'unknown']), availability: z.enum(['in_stock', 'out_of_stock', 'unknown']),
  sponsored: z.boolean(), source: z.enum(['google_shopping', 'comparator', 'marketplace', 'store']), sourceUrl: publicUrl, capturedAt: z.string().datetime({ offset: true }),
});
export const signalSchema = z.object({
  source: z.string().min(1).max(80), label: note, value: z.union([note, z.number().finite()]),
  rating: z.number().min(0).max(1).optional(), count: z.number().int().nonnegative().optional(),
  effect: z.enum(['positive', 'neutral', 'negative', 'blocker']), url: publicUrl.optional(), capturedAt: z.string().datetime({ offset: true }),
});
export type Offer = z.infer<typeof offerSchema>;
export type Signal = z.infer<typeof signalSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Constraints = z.infer<typeof constraintsSchema>;
export interface Country { country: string; currency: string; locale: string; confidence: number; signals?: {signal: string; value: string}[]; needsConfirmation: boolean }
export interface CountryProfile {
  country: string; name: string; currency: string; locale: string; sources: Source[]; detectedBy: unknown[];
  builtAt: string | null; origin: 'seed' | 'researched'; notes: string;
}
export interface ShoppingSummary { id: string; query: string; country: string; status: string }
export type StoredOffer = Offer & { id: string };
export interface Assessment { domain: string; name: string; verdict: string; score: number | null; reasons: string[]; signals: Signal[] }
export interface Recommendation {
  best: string | null; ranked: { offerId: string; rank: number; verdict: string; total: number | null; reason: string }[];
  cheaperButRisky: string[]; excluded: { offerId: string; reason: string }[]; notes: string[];
}
export interface ShoppingRequest extends ShoppingSummary {
  currency: string; offers: StoredOffer[]; stores: Record<string, Assessment>; steps: { stage: string; text: string }[];
  recommendation: Recommendation | null;
}
