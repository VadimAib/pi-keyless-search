import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import ext from '../dist/index.js';

/** A fake pi host: records what the extension registers. */
function fakePi() {
	const tools = [];
	const commands = [];
	ext({
		registerTool: (definition) => tools.push(definition),
		registerCommand: (name, options) => commands.push({name, ...options}),
	});
	return {tools, commands};
}

/** A temp config so the command does not read the real user config. */
function withTempConfig(fn) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-register-'));
	const path = join(dir, 'config.json');
	writeFileSync(path, JSON.stringify({disabled: []}));
	const previous = process.env.PI_KEYLESS_SEARCH_CONFIG;
	process.env.PI_KEYLESS_SEARCH_CONFIG = path;
	try {
		return fn();
	} finally {
		if (previous === undefined) delete process.env.PI_KEYLESS_SEARCH_CONFIG;
		else process.env.PI_KEYLESS_SEARCH_CONFIG = previous;
	}
}

test('the extension registers both tools and the websearch command', () => {
	const {tools, commands} = fakePi();
	assert.deepEqual(tools.map((tool) => tool.name).sort(), ['web_fetch', 'web_search']);
	for (const tool of tools) {
		assert.ok(tool.description, `${tool.name} has a description`);
		assert.equal(tool.parameters.type, 'object');
		assert.ok(Array.isArray(tool.parameters.required));
	}
	assert.deepEqual(commands.map((command) => command.name), ['websearch']);
	assert.match(commands[0].description, /doctor/);
});

test('the websearch command reports doctor output through ctx.ui.notify', async () => {
	await withTempConfig(async () => {
		const {commands} = fakePi();
		const command = commands.find((candidate) => candidate.name === 'websearch');
		const messages = [];
		await command.handler('doctor', {
			ui: {notify: (message, level) => messages.push({message, level})},
		});
		assert.equal(messages.length, 1);
		assert.equal(messages[0].level, 'info');
		assert.match(messages[0].message, /^config: /);
		assert.match(messages[0].message, /engines: \d+ \(\d+ enabled\)/);
	});
});

test('an unknown subcommand prints the usage', async () => {
	await withTempConfig(async () => {
		const {commands} = fakePi();
		const command = commands.find((candidate) => candidate.name === 'websearch');
		const messages = [];
		await command.handler('nonsense', {
			ui: {notify: (message, level) => messages.push({message, level})},
		});
		assert.equal(messages[0].level, 'warning');
		assert.match(messages[0].message, /usage: \/websearch doctor/);
	});
});
