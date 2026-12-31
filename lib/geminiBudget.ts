export const CHAT_BUDGET_MS = 30_000;

/** One monotonic deadline. Timers also bound SDK calls that ignore abort signals. */
export class GeminiBudget {
  private readonly expires: number;

  constructor(ms: number, started = performance.now(), private readonly provider = "Gemini") {
    this.expires = started + ms;
  }

  remaining() {
    const left = this.expires - performance.now();
    if (left <= 0) throw new Error(this.provider + " request timed out");
    return left;
  }

  async wait<T>(start: () => Promise<T>, cancel?: () => void): Promise<T> {
    const ms = this.remaining();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(this.provider + " request timed out"));
        cancel?.();
      }, Math.ceil(ms));
    });
    try {
      const result = await Promise.race([start(), timeout]);
      this.remaining();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
}
