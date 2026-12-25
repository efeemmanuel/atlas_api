/** What somebody may do, as AccessService.getAccess gives it. */
export type AccessMap = { has(key: string): boolean };

/**
 * What somebody may do, narrowed to the features the business has on: a permission of a feature that is off doesn't
 * hold, and `feature:<key>` answers whether that feature is on. Every figure names its feature (measures.ts), so a
 * figure of a switched-off feature never shows, in screens, files, insights, warnings or Ask Atlas, whatever data is left.
 */
export function withFeatures(access: AccessMap, on: Set<string>, moduleOf: (permission: string) => string | null | undefined): AccessMap {
  return { has: (key) => (key.startsWith('feature:') ? on.has(key.slice(8)) : access.has(key) && (!moduleOf(key) || on.has(moduleOf(key)!))) };
}
