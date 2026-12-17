/**
 * Session-local pacing for engines with a published request budget.
 *
 * A recipe sets `minIntervalMs`; the pacer spaces calls to that engine by at
 * least that much, across concurrent searches. A blocked answer (429/403)
 * with `Retry-After` or `X-RateLimit-Reset` parks the engine for that long.
 *
 * A wait longer than `MAX_WAIT_MS` fails fast instead of hanging the tool call:
 * the caller records a failure and the engine stays parked for the next call.
 */

export class Pacer {
	/** The longest a single call will sleep before giving up. */
	static readonly MAX_WAIT_MS = 10_000;

	private readonly nextAt = new Map<string, number>();
	private readonly cooldownUntil = new Map<string, number>();

	/** Wait until `key` may be called again, then reserve the next slot. */
	async wait(key: string, minIntervalMs: number, signal?: AbortSignal): Promise<void> {
		const now = Date.now();
		const delay = this.delay(key);
		// A fast-fail must not consume the next pacing slot.
		if (delay > Pacer.MAX_WAIT_MS) {
			throw new Error(`rate limited: ${key} may be called again in ${Math.ceil(delay / 1000)} s`);
		}
		if (minIntervalMs > 0) this.nextAt.set(key, Math.max(now, now + delay) + minIntervalMs);
		if (delay <= 0) return;
		await sleep(delay, signal);
	}

	/** How long until `key` may be called, in ms; 0 when it is free now. */
	delay(key: string): number {
		const now = Date.now();
		const readyAt = Math.max(this.nextAt.get(key) ?? 0, this.cooldownUntil.get(key) ?? 0);
		return Math.max(0, readyAt - now);
	}

	/** Park `name` for `ms` because the server asked us to back off. */
	cooldown(name: string, ms: number): void {
		if (ms <= 0) return;
		this.cooldownUntil.set(name, Math.max(this.cooldownUntil.get(name) ?? 0, Date.now() + ms));
	}

	/** Forget every reservation (tests, and a fresh session). */
	reset(): void {
		this.nextAt.clear();
		this.cooldownUntil.clear();
	}
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new Error('aborted'));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error('aborted'));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, {once: true});
	});
}

/** One pacer for the extension process: pacing is session-wide. */
export const pacer = new Pacer();
