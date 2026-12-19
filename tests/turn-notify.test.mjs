import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { TurnTracker } from '../turn-tracker.js';
import {
    DEFAULT_CUSTOM_MESSAGE,
    DEFAULT_SETTINGS,
    NOTIFICATION_TAG,
    normalizeSettings,
    isUserAway,
    sanitizePreview,
    formatNotificationPayload,
    TurnNotifier,
} from '../notifier.js';

const ASSISTANT_MSG = {
    is_user: false,
    is_system: false,
    name: 'Seraphina',
    mes: 'She sets the lantern down on the table.',
};

describe('TurnTracker', () => {
    it('notifies once on a normal completed assistant turn', () => {
        const tracker = new TurnTracker();
        assert.deepEqual(tracker.onGenerationStarted('normal', {}, false), { tracked: true });

        const decision = tracker.onMessageReceived(5, 'normal', ASSISTANT_MSG);
        assert.deepEqual(decision, { shouldNotify: true, turnType: 'normal' });

        // Duplicate MESSAGE_RECEIVED for the same turn must not double-notify.
        assert.deepEqual(tracker.onMessageReceived(5, 'normal', ASSISTANT_MSG), {
            shouldNotify: false,
            reason: 'already_notified',
        });

        tracker.onGenerationEnded();
    });

    it('notifies on swipe and continue generations', () => {
        const tracker = new TurnTracker();

        tracker.onGenerationStarted('swipe', {}, false);
        assert.equal(tracker.onMessageReceived(5, 'swipe', ASSISTANT_MSG).shouldNotify, true);
        tracker.onGenerationEnded();

        tracker.onGenerationStarted('continue', {}, false);
        assert.equal(tracker.onMessageReceived(5, 'continue', ASSISTANT_MSG).shouldNotify, true);
        tracker.onGenerationEnded();
    });

    it('handles GENERATION_ENDED arriving slightly before MESSAGE_RECEIVED within grace window', () => {
        let now = 1000;
        const tracker = new TurnTracker({ graceWindowMs: 2000, now: () => now });

        tracker.onGenerationStarted('normal', {}, false);
        tracker.onGenerationEnded();

        now = 2500;
        const decision = tracker.onMessageReceived(3, 'normal', ASSISTANT_MSG);
        assert.equal(decision.shouldNotify, true);
    });

    it('ignores late stray MESSAGE_RECEIVED after grace window expires', () => {
        let now = 1000;
        const tracker = new TurnTracker({ graceWindowMs: 2000, now: () => now });

        tracker.onGenerationStarted('normal', {}, false);
        tracker.onGenerationEnded();

        now = 3500;
        const decision = tracker.onMessageReceived(3, 'normal', ASSISTANT_MSG);
        assert.deepEqual(decision, { shouldNotify: false, reason: 'no_active_turn' });
    });

    it('deliberately excludes impersonate generations', () => {
        const tracker = new TurnTracker();
        assert.deepEqual(tracker.onGenerationStarted('impersonate', {}, false), {
            tracked: false,
            reason: 'ignored_type:impersonate',
        });
        assert.deepEqual(tracker.onMessageReceived(4, 'impersonate', ASSISTANT_MSG), {
            shouldNotify: false,
            reason: 'no_active_turn',
        });
        tracker.onGenerationEnded();
    });

    it('excludes quiet prompts and dry runs without clobbering an active turn', () => {
        const tracker = new TurnTracker();

        assert.deepEqual(tracker.onGenerationStarted('quiet', {}, false), {
            tracked: false,
            reason: 'ignored_type:quiet',
        });
        assert.deepEqual(tracker.onGenerationStarted('normal', { quiet_prompt: 'Summarize' }, false), {
            tracked: false,
            reason: 'quiet_prompt',
        });
        assert.deepEqual(tracker.onGenerationStarted('normal', {}, true), {
            tracked: false,
            reason: 'dry_run',
        });

        // A concurrent dryRun during a live turn must not wipe out the live turn.
        tracker.onGenerationStarted('normal', {}, false);
        tracker.onGenerationStarted('normal', {}, true);
        assert.equal(tracker.onMessageReceived(6, 'normal', ASSISTANT_MSG).shouldNotify, true);
        tracker.onGenerationEnded();
    });

    it('does not notify when generation ends due to API error without MESSAGE_RECEIVED', () => {
        const tracker = new TurnTracker();
        tracker.onGenerationStarted('normal', {}, false);
        tracker.onGenerationEnded();

        assert.equal(tracker.getState().activeTurn, null);
        assert.equal(tracker.getState().lastEndedTurn.notified, false);
    });

    it('suppresses notification when generation is manually stopped', () => {
        const tracker = new TurnTracker();
        tracker.onGenerationStarted('normal', {}, false);
        tracker.onGenerationStopped();

        assert.deepEqual(tracker.onMessageReceived(7, 'normal', ASSISTANT_MSG), {
            shouldNotify: false,
            reason: 'generation_stopped',
        });
        tracker.onGenerationEnded();
    });

    it('suppresses first_message, command, user, and system messages', () => {
        const tracker = new TurnTracker();
        tracker.onGenerationStarted('normal', {}, false);

        assert.equal(tracker.onMessageReceived(0, 'first_message', ASSISTANT_MSG).shouldNotify, false);
        assert.equal(tracker.onMessageReceived(1, 'command', ASSISTANT_MSG).shouldNotify, false);
        assert.equal(tracker.onMessageReceived(2, 'normal', { ...ASSISTANT_MSG, is_user: true }).shouldNotify, false);
        assert.equal(tracker.onMessageReceived(3, 'normal', { ...ASSISTANT_MSG, is_system: true }).shouldNotify, false);

        // The real turn should still remain eligible once the actual assistant reply arrives.
        assert.equal(tracker.onMessageReceived(4, 'normal', ASSISTANT_MSG).shouldNotify, true);
    });

    it('supports sequential group-chat turns and resets cleanly on CHAT_CHANGED', () => {
        const tracker = new TurnTracker();

        tracker.onGenerationStarted('normal', {}, false);
        assert.equal(tracker.onMessageReceived(1, 'normal', { ...ASSISTANT_MSG, name: 'Alice' }).shouldNotify, true);
        tracker.onGenerationEnded();

        tracker.onGenerationStarted('normal', {}, false);
        assert.equal(tracker.onMessageReceived(2, 'normal', { ...ASSISTANT_MSG, name: 'Bob' }).shouldNotify, true);
        tracker.onGenerationEnded();

        tracker.onGenerationStarted('normal', {}, false);
        tracker.reset();
        assert.equal(tracker.onMessageReceived(3, 'normal', ASSISTANT_MSG).shouldNotify, false);
    });
});

describe('Settings, Away Detection, Sanitizer, and Payload Formatter', () => {
    it('normalizes settings with hidden_only and discreet defaults', () => {
        const normalized = normalizeSettings({ privacyMode: 'invalid', triggerMode: 'bogus', enabled: 'yes' });
        assert.deepEqual(normalized, DEFAULT_SETTINGS);
        assert.equal(normalized.triggerMode, 'hidden_only');
        assert.equal(normalized.privacyMode, 'discreet');
        assert.equal(normalized.customMessage, DEFAULT_CUSTOM_MESSAGE);
    });

    it('evaluates away detection for hidden_only vs hidden_or_unfocused', () => {
        const visibleFocused = { hidden: false, visibilityState: 'visible', hasFocus: () => true };
        const visibleUnfocused = { hidden: false, visibilityState: 'visible', hasFocus: () => false };
        const hiddenTab = { hidden: true, visibilityState: 'hidden', hasFocus: () => false };

        assert.equal(isUserAway('hidden_only', visibleFocused), false);
        assert.equal(isUserAway('hidden_only', visibleUnfocused), false);
        assert.equal(isUserAway('hidden_only', hiddenTab), true);

        assert.equal(isUserAway('hidden_or_unfocused', visibleFocused), false);
        assert.equal(isUserAway('hidden_or_unfocused', visibleUnfocused), true);
        assert.equal(isUserAway('hidden_or_unfocused', hiddenTab), true);
    });

    it('strips reasoning blocks, HTML, and Markdown while preserving snake_case', () => {
        const raw = [
            '<think>Internal secret chain of thought.</think>',
            '### Heading',
            '> **Hello** *world* from `my_helper_fn` &amp; [SillyTavern](https://example.com)!<br>Next line.',
        ].join('\n');

        const cleaned = sanitizePreview(raw);
        assert.equal(cleaned, 'Heading Hello world from my_helper_fn & SillyTavern! Next line.');
    });

    it('strips unclosed thinking blocks and falls back gracefully when nothing remains', () => {
        assert.equal(sanitizePreview('<thinking>cut off before closing'), '');

        const payload = formatNotificationPayload(
            { ...DEFAULT_SETTINGS, privacyMode: 'preview' },
            { name: 'Oracle', mes: '<think>only thoughts</think>' },
        );
        assert.equal(payload.title, 'Oracle');
        assert.equal(payload.options.body, DEFAULT_CUSTOM_MESSAGE);
    });

    it('truncates long snippets cleanly at word boundaries', () => {
        const longText = 'The quick brown fox jumps over the lazy dog repeatedly in a moonlit forest clearing near the old stone bridge beyond the river.';
        const snippet = sanitizePreview(longText, 50);
        assert.ok(snippet.endsWith('…'));
        assert.ok(snippet.length <= 51);
        assert.ok(!snippet.endsWith(' …'));
    });

    it('formats payloads accurately for discreet, character, and preview modes', () => {
        const discreet = formatNotificationPayload(
            { ...DEFAULT_SETTINGS, privacyMode: 'discreet' },
            ASSISTANT_MSG,
            { url: 'http://localhost:8000/' },
        );
        assert.equal(discreet.title, 'SillyTavern');
        assert.equal(discreet.options.body, 'Model finished a turn');
        assert.equal(discreet.options.tag, NOTIFICATION_TAG);
        assert.equal(discreet.options.renotify, true);
        assert.equal(discreet.options.data.url, 'http://localhost:8000/');

        const character = formatNotificationPayload(
            { ...DEFAULT_SETTINGS, privacyMode: 'character', customMessage: 'Reply ready' },
            ASSISTANT_MSG,
        );
        assert.equal(character.title, 'Seraphina');
        assert.equal(character.options.body, 'Reply ready');

        const preview = formatNotificationPayload(
            { ...DEFAULT_SETTINGS, privacyMode: 'preview', silent: true },
            ASSISTANT_MSG,
            { isTest: true },
        );
        assert.equal(preview.title, 'Seraphina');
        assert.equal(preview.options.body, 'She sets the lantern down on the table. (Test)');
        assert.equal(preview.options.silent, true);
    });
});

describe('TurnNotifier', () => {
    it('applies the same away settings to completed turns and delayed tests', async () => {
        const shown = [];
        const notifier = new TurnNotifier({ swUrl: 'https://example.com/sw.js' });
        notifier.notify = async payload => {
            shown.push(payload);
            return { delivered: true, via: 'service_worker' };
        };
        const settings = { ...DEFAULT_SETTINGS, privacyMode: 'preview', silent: true };
        const tab = { hidden: false, hasFocus: () => true };
        const test = () => notifier.notifyIfAway(settings, null, { isTest: true }, tab);
        const reply = () => notifier.notifyIfAway(settings, ASSISTANT_MSG, {}, tab);

        assert.equal((await test()).reason, 'active');
        tab.hasFocus = () => false;
        assert.equal((await reply()).reason, 'visible_unfocused');
        assert.equal((await test()).reason, 'visible_unfocused');
        assert.equal(shown.length, 0);

        tab.hidden = true;
        assert.equal((await test()).delivered, true);
        assert.equal(shown[0].title, 'SillyTavern');
        assert.equal(shown[0].options.body, `${DEFAULT_CUSTOM_MESSAGE} (Test)`);
        assert.equal(shown[0].options.silent, true);

        tab.hidden = false;
        settings.triggerMode = 'hidden_or_unfocused';
        assert.equal((await reply()).delivered, true);
        assert.equal(shown[1].options.body, ASSISTANT_MSG.mes);

        settings.enabled = false;
        assert.equal((await test()).reason, 'disabled');
        assert.equal((await reply()).reason, 'disabled');
        assert.equal(shown.length, 2);
    });

    it('reports unsupported and insecure states accurately', () => {
        const unsupported = new TurnNotifier({
            swUrl: 'https://example.com/sw.js',
            env: { window: { isSecureContext: true }, navigator: {}, Notification: null },
        });
        assert.equal(unsupported.getStatus().state, 'unsupported');
        assert.equal(unsupported.getStatus().canNotify, false);

        const FakeNotification = class {
            static permission = 'granted';
        };
        const insecure = new TurnNotifier({
            swUrl: 'http://192.168.1.50:8000/sw.js',
            env: { window: { isSecureContext: false }, navigator: {}, Notification: FakeNotification },
        });
        assert.equal(insecure.getStatus().state, 'insecure');
        assert.equal(insecure.getStatus().canNotify, false);
    });

    it('checks permission again when a delayed test runs in the background', async () => {
        class FakeNotification {
            static permission = 'granted';
        }
        const notifier = new TurnNotifier({
            swUrl: 'https://example.com/sw.js',
            env: { window: { isSecureContext: true }, Notification: FakeNotification },
        });
        assert.equal(notifier.getStatus().canNotify, true);
        FakeNotification.permission = 'denied';
        const result = await notifier.notifyIfAway(DEFAULT_SETTINGS, null, { isTest: true }, { hidden: true });
        assert.deepEqual(result, { delivered: false, reason: 'denied' });
    });

    it('keeps real and test alerts until SillyTavern is visible and focused after fullscreen', async () => {
        const shown = [];
        const closed = [];
        const fakeReg = {
            active: { state: 'activated' },
            async showNotification(title, options) {
                shown.push({ title, options });
            },
            async getNotifications() {
                const tags = [...shown.map(n => n.options.tag), 'unrelated'];
                return tags.map(tag => ({ tag, close: () => closed.push(tag) }));
            },
        };

        class FakeNotification {
            static permission = 'granted';
        }

        const notifier = new TurnNotifier({
            swUrl: 'http://localhost:8000/scripts/extensions/third-party/sillytavern-turn-notify/sw.js',
            env: {
                window: { isSecureContext: true },
                navigator: {
                    serviceWorker: {
                        register: async () => fakeReg,
                    },
                },
                Notification: FakeNotification,
            },
        });

        assert.equal(await notifier.registerServiceWorker(), true);
        assert.equal(notifier.getStatus().deliveryMode, 'service_worker');

        const payload = formatNotificationPayload(DEFAULT_SETTINGS, ASSISTANT_MSG);
        const result = await notifier.notify(payload);
        assert.deepEqual(result, { delivered: true, via: 'service_worker' });
        assert.equal(shown.length, 1);
        assert.equal(shown[0].title, 'SillyTavern');
        assert.equal(shown[0].options.body, 'Model finished a turn');

        const tab = { hidden: true, hasFocus: () => false };
        await notifier.notifyIfAway(DEFAULT_SETTINGS, null, { isTest: true }, tab);
        assert.equal(shown.length, 2);
        const testTag = shown[1].options.tag;
        assert.notEqual(testTag, NOTIFICATION_TAG);

        await notifier.dismissOnReturn(DEFAULT_SETTINGS, { hidden: true, hasFocus: () => true });
        assert.deepEqual(closed, []);

        // Exiting fullscreen in a different window can uncover the tab before focus returns.
        tab.hidden = false;
        await notifier.dismissOnReturn(DEFAULT_SETTINGS, tab);
        assert.deepEqual(closed, []);

        tab.hasFocus = () => true;
        await notifier.dismissOnReturn({ ...DEFAULT_SETTINGS, autoDismiss: false }, tab);
        assert.deepEqual(closed, []);
        await notifier.dismissOnReturn(DEFAULT_SETTINGS, tab);
        assert.deepEqual(closed, [NOTIFICATION_TAG, testTag]);
    });

    it('falls back to Window Notification API, focuses window on click, and closes on dismissAll', async () => {
        const instances = [];
        let focused = false;

        class FakeNotification {
            static permission = 'granted';
            constructor(title, options) {
                this.title = title;
                this.options = options;
                this.closed = false;
                instances.push(this);
            }
            close() {
                this.closed = true;
                this.onclose?.();
            }
        }

        const notifier = new TurnNotifier({
            swUrl: 'http://localhost:8000/sw.js',
            env: {
                window: {
                    isSecureContext: true,
                    focus: () => { focused = true; },
                },
                navigator: {
                    serviceWorker: {
                        register: async () => {
                            throw new Error('Private browsing disables SW');
                        },
                    },
                },
                Notification: FakeNotification,
            },
        });

        assert.equal(await notifier.registerServiceWorker(), false);
        assert.equal(notifier.getStatus().deliveryMode, 'window_api');

        const payload = formatNotificationPayload(DEFAULT_SETTINGS, ASSISTANT_MSG);
        const res = await notifier.notify(payload);
        assert.deepEqual(res, { delivered: true, via: 'window_api' });
        assert.equal(instances.length, 1);

        // Simulate clicking the notification.
        instances[0].onclick();
        assert.equal(focused, true);
        assert.equal(instances[0].closed, true);

        // Deliver another notification and test dismissAll().
        await notifier.notify(payload);
        assert.equal(instances.length, 2);
        assert.equal(instances[1].closed, false);
        await notifier.dismissAll();
        assert.equal(instances[1].closed, true);
    });
});

describe('Service Worker (sw.js)', () => {
    async function loadServiceWorker(mockClients) {
        const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
        const listeners = new Map();
        let skipWaitingCalled = false;

        const sandbox = {
            URL,
            self: {
                location: { origin: 'http://localhost:8000' },
                skipWaiting: () => { skipWaitingCalled = true; },
                clients: mockClients,
                addEventListener: (event, fn) => listeners.set(event, fn),
            },
        };

        vm.runInNewContext(source, sandbox);
        return {
            listeners,
            get skipWaitingCalled() {
                return skipWaitingCalled;
            },
        };
    }

    it('calls skipWaiting on install and focuses the matching tab on notificationclick', async () => {
        let focusedClient = null;
        let openedUrl = null;
        const mockClients = {
            async matchAll(opts) {
                assert.equal(opts.includeUncontrolled, true);
                return [
                    { url: 'http://localhost:8000/other', focus: async () => { focusedClient = 'other'; } },
                    { url: 'http://localhost:8000/', focus: async () => { focusedClient = 'exact'; } },
                ];
            },
            async openWindow(url) {
                openedUrl = url;
            },
        };

        const sw = await loadServiceWorker(mockClients);
        sw.listeners.get('install')();
        assert.equal(sw.skipWaitingCalled, true);

        let closed = false;
        let waitPromise = null;
        sw.listeners.get('notificationclick')({
            notification: {
                data: { url: 'http://localhost:8000/' },
                close: () => { closed = true; },
            },
            waitUntil: (promise) => { waitPromise = promise; },
        });

        await waitPromise;
        assert.equal(closed, true);
        assert.equal(focusedClient, 'exact');
        assert.equal(openedUrl, null);
    });

    it('opens a new window when no SillyTavern tab is open', async () => {
        let openedUrl = null;
        const mockClients = {
            async matchAll() {
                return [];
            },
            async openWindow(url) {
                openedUrl = url;
            },
        };

        const sw = await loadServiceWorker(mockClients);
        let waitPromise = null;
        sw.listeners.get('notificationclick')({
            notification: {
                data: { url: '/' },
                close: () => {},
            },
            waitUntil: (promise) => { waitPromise = promise; },
        });

        await waitPromise;
        assert.equal(openedUrl, 'http://localhost:8000/');
    });
});

describe('Manifest & Settings Template integrity', () => {
    it('manifest.json is valid and references existing entry files', async () => {
        const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
        assert.equal(manifest.display_name, 'Turn Notify');
        assert.equal(manifest.js, 'index.js');
        assert.equal(manifest.css, 'style.css');

        const jsContent = await readFile(new URL(`../${manifest.js}`, import.meta.url), 'utf8');
        const cssContent = await readFile(new URL(`../${manifest.css}`, import.meta.url), 'utf8');
        assert.ok(jsContent.length > 0);
        assert.ok(cssContent.length > 0);
    });

    it('settings.html includes every control ID referenced by index.js', async () => {
        const html = await readFile(new URL('../settings.html', import.meta.url), 'utf8');
        const expectedIds = [
            'turn_notify_settings',
            'turn_notify_status_banner',
            'turn_notify_status_icon',
            'turn_notify_status_title',
            'turn_notify_status_detail',
            'turn_notify_enabled',
            'turn_notify_privacy_mode',
            'turn_notify_custom_message',
            'turn_notify_preview_hint',
            'turn_notify_trigger_mode',
            'turn_notify_auto_dismiss',
            'turn_notify_silent',
            'turn_notify_request_btn',
            'turn_notify_test_btn',
            'turn_notify_away_test_btn',
            'turn_notify_away_test_result',
        ];

        for (const id of expectedIds) {
            assert.ok(html.includes(`id="${id}"`), `Missing element #${id} in settings.html`);
        }
    });
});
