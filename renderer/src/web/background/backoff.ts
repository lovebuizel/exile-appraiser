/** 連續失敗第 `failures` 次(1 起算)之後隔多久再試:每次加倍,到 `max` 為止 */
export const backoffMs = (failures: number, base: number, max: number): number => Math.min(max, base * 2 ** (Math.max(1, failures) - 1))
