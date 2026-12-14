import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

const CONTENT_TYPES = {
	'.json': 'application/json',
	'.html': 'text/html; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
};

/**
 * A local HTTP server for offline tests.
 *
 * A request is answered by, in order:
 * 1. `routes[pathname]` — a fixture object, or a function `(request) => fixture`;
 * 2. a file of the same name in `test/fixtures/`;
 * 3. 404.
 *
 * A fixture is `{status?, body?, headers?}`. Every request is recorded in
 * `requests` as `{method, path, query, headers, body}`.
 */
export async function startServer(options = {}) {
	const routes = options.routes ?? {};
	const requests = [];

	// Set once the port is known, so a route function sees the real origin.
	let origin = 'http://127.0.0.1';

	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? '/', origin);
		const body = await readBody(request);
		requests.push({
			method: request.method,
			path: url.pathname,
			query: url.searchParams,
			headers: request.headers,
			body,
		});

		let fixture;
		try {
			fixture = await resolveFixture(routes, url);
		} catch (error) {
			response.writeHead(500, {'content-type': 'text/plain'});
			response.end(`fixture error: ${error.message}`);
			return;
		}

		if (!fixture) {
			response.writeHead(404, {'content-type': 'text/plain'});
			response.end(`no fixture for ${url.pathname}`);
			return;
		}

		const {status = 200, body: payload = '', headers = {}} = fixture;
		response.writeHead(status, headers);
		response.end(payload);
	});

	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const {port} = server.address();
	origin = `http://127.0.0.1:${port}`;

	return {
		base: `http://127.0.0.1:${port}`,
		port,
		requests,
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}

async function resolveFixture(routes, url) {
	const route = routes[url.pathname];
	if (route !== undefined) {
		return typeof route === 'function' ? route(url) : route;
	}
	const file = join(fixturesDir, url.pathname);
	if (!existsSync(file)) return undefined;
	return {
		body: await readFile(file),
		headers: {'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream'},
	};
}

function readBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		request.on('data', (chunk) => chunks.push(chunk));
		request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		request.on('error', reject);
	});
}

/** Run `fn` with a server, and always close it. */
export async function withServer(options, fn) {
	const server = await startServer(options);
	try {
		return await fn(server);
	} finally {
		await server.close();
	}
}
