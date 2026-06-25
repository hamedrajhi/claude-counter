'use strict';

/*
 * Token counting worker.
 *
 * Runs the vendored o200k_base tokenizer off the main thread so that even very
 * large pastes never freeze the popup UI. The main thread posts the latest text
 * along with a monotonically increasing request id; we echo the id back so the
 * UI can discard stale results from earlier, superseded inputs.
 */

let tokenizerReady = false;
let loadError = null;

try {
	// Loads synchronously into the worker's global scope, exposing
	// `GPTTokenizer_o200k_base` on `self`.
	importScripts('../vendor/o200k_base.js');
	tokenizerReady = Boolean(self.GPTTokenizer_o200k_base?.countTokens);
	if (!tokenizerReady) {
		loadError = 'Tokenizer loaded but countTokens is unavailable.';
	}
} catch (err) {
	loadError = (err && err.message) || 'Failed to load tokenizer.';
}

function countTokens(text) {
	if (!text) return 0;
	const tokenizer = self.GPTTokenizer_o200k_base;
	return tokenizer.countTokens(text);
}

self.onmessage = (event) => {
	const data = event.data || {};
	const { id, text } = data;

	if (!tokenizerReady) {
		self.postMessage({ id, ok: false, error: loadError || 'Tokenizer not ready.' });
		return;
	}

	try {
		const tokens = countTokens(typeof text === 'string' ? text : '');
		self.postMessage({ id, ok: true, tokens });
	} catch (err) {
		self.postMessage({ id, ok: false, error: (err && err.message) || 'Token counting failed.' });
	}
};

// Let the main thread know the worker is alive and whether the tokenizer loaded.
self.postMessage({ id: 'ready', ready: tokenizerReady, error: loadError });
