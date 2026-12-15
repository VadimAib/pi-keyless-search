import assert from 'node:assert/strict';
import {test} from 'node:test';
import {firstWords, tagQuery, tagQueryString} from '../dist/query.js';

test('one word is one tag', () => {
	assert.deepEqual(tagQuery('linear'), ['linear']);
});

test('two and three words are all kept, lowercased', () => {
	assert.deepEqual(tagQuery('Linear B'), ['linear', 'b']);
	assert.deepEqual(tagQuery('rust async runtime'), ['rust', 'async', 'runtime']);
});

test('four or more words keep the three longest meaningful words in order', () => {
	assert.deepEqual(
		tagQuery('the linear regression model comparison'),
		['linear', 'regression', 'comparison'],
	);
});

test('a query of stop words only keeps its words', () => {
	assert.deepEqual(tagQuery('the of'), ['the', 'of']);
});

test('punctuation separates words', () => {
	assert.deepEqual(tagQuery('rust, async; runtime'), ['rust', 'async', 'runtime']);
});

test('tagQueryString repeats the tag parameter', () => {
	assert.equal(tagQueryString('linear b'), 'tag=linear&tag=b');
	assert.equal(tagQueryString('rust async runtime'), 'tag=rust&tag=async&tag=runtime');
});

test('firstWords returns a strictly shorter prefix', () => {
	assert.equal(firstWords('linear b', 2), 'linear');
	assert.equal(firstWords('a b c d', 2), 'a b');
	assert.equal(firstWords('a b c d', 3), 'a b c');
});

test('firstWords has no answer for a one-word query', () => {
	assert.equal(firstWords('linear', 2), undefined);
	assert.equal(firstWords('   ', 2), undefined);
});
