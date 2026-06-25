'use strict';

(() => {
	const CONTEXT_LIMIT_TOKENS = 200000;
	const DEBOUNCE_MS = 120;

	const els = {
		input: document.getElementById('cc-input'),
		tokens: document.getElementById('cc-tokens'),
		chars: document.getElementById('cc-chars'),
		words: document.getElementById('cc-words'),
		contextLabel: document.getElementById('cc-context-label'),
		progressFill: document.getElementById('cc-progress-fill'),
		progress: document.querySelector('.cc-progress'),
		status: document.getElementById('cc-status'),
		clear: document.getElementById('cc-clear'),
		hint: document.getElementById('cc-hint')
	};

	const nf = new Intl.NumberFormat();

	// --- Token counting backend -------------------------------------------------
	// Primary path: a Web Worker so tokenizing megabytes of text never blocks the
	// popup's UI thread. Fallback path: load the tokenizer on the main thread if
	// the worker can't be created for some reason.

	let worker = null;
	let workerReady = false;
	let fallbackTokenizer = null;
	let requestSeq = 0;
	let latestRequestId = 0;
	const pending = new Map(); // id -> resolve

	function initWorker() {
		try {
			worker = new Worker('token-worker.js');
			worker.onmessage = (event) => {
				const data = event.data || {};
				if (data.id === 'ready') {
					workerReady = Boolean(data.ready);
					if (!workerReady) initFallback(data.error);
					return;
				}
				const resolve = pending.get(data.id);
				if (!resolve) return; // stale / superseded request
				pending.delete(data.id);
				resolve(data);
			};
			worker.onerror = () => {
				worker = null;
				workerReady = false;
				initFallback('Worker failed to start.');
			};
		} catch (err) {
			initFallback((err && err.message) || 'Worker unavailable.');
		}
	}

	function initFallback(reason) {
		// Lazily inject the tokenizer into the popup document and count on the main
		// thread. Slower for very large inputs, but keeps the feature working.
		if (fallbackTokenizer || document.getElementById('cc-tokenizer-fallback')) return;
		const script = document.createElement('script');
		script.id = 'cc-tokenizer-fallback';
		script.src = '../vendor/o200k_base.js';
		script.onload = () => {
			fallbackTokenizer = self.GPTTokenizer_o200k_base || null;
			// Re-run the count once the fallback is ready.
			scheduleCount();
		};
		script.onerror = () => {
			setStatus('Tokenizer failed to load', 'error');
		};
		document.head.appendChild(script);
		if (reason) console.warn('[Claude Counter] Falling back to main-thread tokenizer:', reason);
	}

	function countTokens(text) {
		const id = ++requestSeq;
		latestRequestId = id;

		if (worker && workerReady) {
			return new Promise((resolve) => {
				pending.set(id, resolve);
				worker.postMessage({ id, text });
			});
		}

		if (fallbackTokenizer?.countTokens) {
			try {
				return Promise.resolve({ id, ok: true, tokens: fallbackTokenizer.countTokens(text) });
			} catch (err) {
				return Promise.resolve({ id, ok: false, error: (err && err.message) || 'Count failed.' });
			}
		}

		// Backend not ready yet; report a pending state without a number.
		return Promise.resolve({ id, ok: false, pending: true });
	}

	// --- UI updates -------------------------------------------------------------

	function setStatus(text, kind) {
		els.status.textContent = text || '';
		els.status.className = 'cc-status' + (kind ? ` cc-status--${kind}` : '');
	}

	function countWords(text) {
		if (!text) return 0;
		const matches = text.match(/\S+/g);
		return matches ? matches.length : 0;
	}

	function renderTokens(tokens) {
		els.tokens.textContent = nf.format(tokens);

		const pct = CONTEXT_LIMIT_TOKENS > 0 ? (tokens / CONTEXT_LIMIT_TOKENS) * 100 : 0;
		const clamped = Math.max(0, Math.min(100, pct));
		els.progressFill.style.width = `${clamped}%`;
		els.progress.setAttribute('aria-valuenow', String(Math.round(clamped)));

		const over = tokens > CONTEXT_LIMIT_TOKENS;
		els.progressFill.classList.toggle('cc-over', over);

		const pctLabel = pct < 1 && tokens > 0 ? '<1' : Math.round(pct);
		els.contextLabel.textContent = `${pctLabel}% of 200K context window`;
		if (over) {
			els.contextLabel.textContent += ' — exceeds limit';
		}
	}

	// --- Input handling ---------------------------------------------------------

	let debounceTimer = null;

	function updateCheapStats(text) {
		// These are O(n) but trivial; safe to run synchronously on input.
		els.chars.textContent = nf.format(text.length);
		els.words.textContent = nf.format(countWords(text));
	}

	async function runCount() {
		const text = els.input.value;
		if (!text) {
			renderTokens(0);
			setStatus('');
			return;
		}

		setStatus('Counting…', 'counting');
		const result = await countTokens(text);

		// Ignore results from inputs that have since been superseded.
		if (result.id !== latestRequestId) return;

		if (result.ok) {
			renderTokens(result.tokens);
			setStatus('');
		} else if (result.pending) {
			setStatus('Loading tokenizer…', 'counting');
		} else {
			setStatus(result.error || 'Count failed', 'error');
		}
	}

	function scheduleCount() {
		clearTimeout(debounceTimer);
		debounceTimer = setTimeout(runCount, DEBOUNCE_MS);
	}

	function onInput() {
		const text = els.input.value;
		updateCheapStats(text);
		// Show a big-paste hint so the user knows counting is in progress.
		els.hint.textContent = text.length > 200000 ? 'Large input — counting in background' : '';
		scheduleCount();
	}

	els.input.addEventListener('input', onInput);

	els.clear.addEventListener('click', () => {
		els.input.value = '';
		updateCheapStats('');
		renderTokens(0);
		setStatus('');
		els.hint.textContent = '';
		els.input.focus();
	});

	// --- Boot -------------------------------------------------------------------

	initWorker();
	els.input.focus();
})();
