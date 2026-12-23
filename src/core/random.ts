/** El generador trabaja con enteros de 32 bits: por encima, dos semillas distintas darían lo mismo. */
export const MAX_SEED = 4_294_967_295;

/** Entero válido entre 1 y MAX_SEED; lo que no sea un número vale 1. */
export function normalizeSeed(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(MAX_SEED, Math.max(1, n)) : 1;
}

/** Generador determinista (mulberry32): misma semilla, misma simulación. */
export class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(lo: number, hi: number) {
    return lo + (hi - lo) * this.next();
  }

  pick<T>(items: T[]): T {
    return items[Math.min(items.length - 1, Math.floor(this.next() * items.length))];
  }

  weighted<T>(items: T[], weight: (item: T) => number): T {
    const total = items.reduce((sum, i) => sum + weight(i), 0);
    let r = this.next() * total;
    for (const item of items) {
      r -= weight(item);
      if (r <= 0) return item;
    }
    return items[items.length - 1];
  }
}
