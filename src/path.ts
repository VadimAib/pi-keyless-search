/** Slash-separated paths into a JSON value: `message/items`, `hits/hits`. */

export function getPath(value: unknown, path: string): unknown {
	let current: unknown = value;
	for (const part of path.split('/')) {
		if (part === '') continue;
		if (current === null || typeof current !== 'object') return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

/** Read a string field, or `undefined` when it is absent or not a string. */
export function getString(value: unknown, path: string): string | undefined {
	const found = getPath(value, path);
	return typeof found === 'string' && found ? found : undefined;
}
