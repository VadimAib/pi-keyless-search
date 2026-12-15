import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {test} from 'node:test';
import {pacer} from '../dist/pace.js';

test('a minimum interval spaces two calls to the same engine', async () => {
	pacer.reset();
	const started = Date.now();
	await pacer.wait('slow', 60);
	await pacer.wait('slow', 60);
	assert.ok(Date.now() - started >= 55, `waited ${Date.now() - started} ms`);
});

test('different engines do not wait for each other', async () => {
	pacer.reset();
	const started = Date.now();
	await pacer.wait('a', 5000);
	await pacer.wait('b', 5000);
	assert.ok(Date.now() - started < 1000);
});

test('a long cooldown fails fast instead of hanging the call', async () => {
	pacer.reset();
	pacer.cooldown('parked', 60_000);
	await assert.rejects(pacer.wait('parked', 0), /rate limited: parked may be called again in 60 s/);
});

test('a wait is cancelled by the abort signal', async () => {
	pacer.reset();
	await pacer.wait('cancelled', 5000); // reserve the next slot
	const controller = new AbortController();
	const waiting = pacer.wait('cancelled', 5000, controller.signal);
	controller.abort(new Error('stop'));
	await assert.rejects(waiting, /stop/);
});
