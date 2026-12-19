/**
 * Notification formatting, sanitization, away detection, Service Worker
 * registration, and delivery with automatic Window Notification API fallback.
 */

export const MODULE_NAME = 'turn_notify';
export const NOTIFICATION_TAG = 'st-turn-notify';
const TEST_NOTIFICATION_TAG = `${NOTIFICATION_TAG}-test`;
export const DEFAULT_CUSTOM_MESSAGE = 'Model finished a turn';
export const MAX_PREVIEW_LENGTH = 120;
export const DEFAULT_ICON_PATH = '/favicon.ico';

export const PRIVACY_MODES = Object.freeze(['discreet', 'character', 'preview']);
export const TRIGGER_MODES = Object.freeze(['hidden_only', 'hidden_or_unfocused']);

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    privacyMode: 'discreet',
    customMessage: DEFAULT_CUSTOM_MESSAGE,
    triggerMode: 'hidden_only',
    autoDismiss: true,
    silent: false,
});

/**
 * Merge persisted extension settings with safe defaults.
 *
 * @param {Record<string, any> | undefined | null} raw
 * @returns {typeof DEFAULT_SETTINGS & Record<string, any>}
 */
export function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
        enabled: typeof source.enabled === 'boolean' ? source.enabled : DEFAULT_SETTINGS.enabled,
        privacyMode: PRIVACY_MODES.includes(source.privacyMode)
            ? source.privacyMode
            : DEFAULT_SETTINGS.privacyMode,
        customMessage: typeof source.customMessage === 'string'
            ? source.customMessage
            : DEFAULT_SETTINGS.customMessage,
        triggerMode: TRIGGER_MODES.includes(source.triggerMode)
            ? source.triggerMode
            : DEFAULT_SETTINGS.triggerMode,
        autoDismiss: typeof source.autoDismiss === 'boolean'
            ? source.autoDismiss
            : DEFAULT_SETTINGS.autoDismiss,
        silent: typeof source.silent === 'boolean' ? source.silent : DEFAULT_SETTINGS.silent,
    };
}

/**
 * Determine whether the user is currently away from the SillyTavern page.
 *
 * @param {'hidden_only' | 'hidden_or_unfocused'} triggerMode
 * @param {Document | { hidden?: boolean, visibilityState?: string, hasFocus?: () => boolean }} [doc]
 * @returns {boolean}
 */
export function isUserAway(triggerMode = DEFAULT_SETTINGS.triggerMode, doc = globalThis.document) {
    if (!doc) {
        return false;
    }

    const isHidden = Boolean(doc.hidden || doc.visibilityState === 'hidden');
    if (triggerMode === 'hidden_or_unfocused') {
        const hasFocus = typeof doc.hasFocus === 'function' ? doc.hasFocus() : true;
        return isHidden || !hasFocus;
    }

    return isHidden;
}

/**
 * Determine whether the user is actively viewing and focused on the page.
 *
 * @param {Document | { hidden?: boolean, visibilityState?: string, hasFocus?: () => boolean }} [doc]
 * @returns {boolean}
 */
export function isUserActive(doc = globalThis.document) {
    if (!doc) {
        return false;
    }

    const isHidden = Boolean(doc.hidden || doc.visibilityState === 'hidden');
    const hasFocus = typeof doc.hasFocus === 'function' ? doc.hasFocus() : true;
    return !isHidden && hasFocus;
}

const HTML_ENTITY_MAP = Object.freeze({
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&#x27;': "'",
});

/**
 * Sanitize raw assistant text for display in OS notification previews:
 * removes chain-of-thought blocks, strips HTML/Markdown syntax, collapses
 * whitespace, and truncates cleanly.
 *
 * @param {string} rawText
 * @param {number} [maxLength]
 * @returns {string}
 */
export function sanitizePreview(rawText, maxLength = MAX_PREVIEW_LENGTH) {
    if (typeof rawText !== 'string' || rawText.length === 0) {
        return '';
    }

    let text = rawText;

    // Strip closed or truncated chain-of-thought / reasoning blocks.
    text = text.replace(
        /<(?:think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?(?:<\/(?:think|thinking|thought|reasoning)>|$)/gi,
        ' ',
    );

    // Strip details blocks often used for collapsible reasoning or status widgets.
    text = text.replace(/<details\b[^>]*>[\s\S]*?(?:<\/details>|$)/gi, ' ');

    // Remove remaining HTML tags (replacing with space to avoid gluing words).
    text = text.replace(/<[^>]+>/g, ' ');

    // Decode common HTML entities.
    text = text.replace(/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/gi, (match) => {
        return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
    });

    // Convert Markdown links/images to readable text.
    text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

    // Remove fenced code block markers while preserving inner content.
    text = text.replace(/```[a-z0-9_-]*\s*/gi, ' ');
    text = text.replace(/`/g, '');

    // Strip heading / blockquote / horizontal rule prefixes at line starts.
    text = text.replace(/^[ \t]*(?:#{1,6}\s+|>\s*|[-*_]{3,}[ \t]*$)/gm, '');

    // Strip Markdown emphasis delimiters without breaking snake_case words.
    text = text.replace(/(\*{1,3}|~{2})([^*~]+?)\1/g, '$2');
    text = text.replace(/(^|[^\w])(_{1,3})([^_]+?)\2(?=[^\w]|$)/g, '$1$3');

    // Collapse whitespace and trim.
    text = text.replace(/\s+/g, ' ').trim();

    if (text.length <= maxLength) {
        return text;
    }

    const slice = text.slice(0, maxLength);
    const lastSpace = slice.lastIndexOf(' ');
    const minBreak = Math.floor(maxLength * 0.7);
    const truncated = lastSpace >= minBreak ? slice.slice(0, lastSpace) : slice;

    return `${truncated.trimEnd()}…`;
}

/**
 * Format notification title and options according to the selected privacy mode.
 *
 * @param {ReturnType<typeof normalizeSettings>} settings
 * @param {{ name?: string, mes?: string } | null} [message]
 * @param {{ url?: string, icon?: string, isTest?: boolean }} [meta]
 * @returns {{ title: string, options: NotificationOptions }}
 */
export function formatNotificationPayload(settings, message = null, meta = {}) {
    const normalized = normalizeSettings(settings);
    const fallbackBody = normalized.customMessage.trim() || DEFAULT_CUSTOM_MESSAGE;
    const characterName = typeof message?.name === 'string' && message.name.trim().length > 0
        ? message.name.trim()
        : 'SillyTavern';

    let title = 'SillyTavern';
    let body = fallbackBody;

    if (normalized.privacyMode === 'character') {
        title = characterName;
        body = fallbackBody;
    } else if (normalized.privacyMode === 'preview') {
        title = characterName;
        const snippet = sanitizePreview(message?.mes || '');
        body = snippet || fallbackBody;
    }

    if (meta.isTest) {
        body = `${body} (Test)`;
    }

    const options = {
        body,
        icon: meta.icon || DEFAULT_ICON_PATH,
        // A delayed test must not replace a real reply that arrived in the meantime.
        tag: meta.isTest ? TEST_NOTIFICATION_TAG : NOTIFICATION_TAG,
        renotify: true,
        silent: Boolean(normalized.silent),
        data: {
            url: meta.url || '/',
            timestamp: Date.now(),
        },
    };

    return { title, options };
}

/**
 * Wait briefly for an installing/waiting Service Worker registration to become active.
 *
 * @param {ServiceWorkerRegistration} registration
 * @param {number} [timeoutMs]
 * @returns {Promise<ServiceWorkerRegistration>}
 */
function waitForActiveWorker(registration, timeoutMs = 3000) {
    if (registration.active) {
        return Promise.resolve(registration);
    }

    const worker = registration.installing || registration.waiting;
    if (!worker || typeof worker.addEventListener !== 'function') {
        return Promise.resolve(registration);
    }

    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            worker.removeEventListener('statechange', onStateChange);
            resolve(registration);
        };

        const onStateChange = () => {
            if (worker.state === 'activated' || worker.state === 'redundant') {
                finish();
            }
        };

        const timer = setTimeout(finish, timeoutMs);
        worker.addEventListener('statechange', onStateChange);
    });
}

/**
 * Manages browser notification permissions, scoped Service Worker registration,
 * notification dispatch (SW primary + Window API fallback), and auto-dismiss.
 */
export class TurnNotifier {
    #swUrl;
    #env;
    #swRegistration = null;
    #swError = null;
    #activeWindowNotifications = new Set();

    /**
     * @param {{
     *   swUrl: string,
     *   env?: {
     *     window?: any,
     *     navigator?: any,
     *     Notification?: any,
     *   }
     * }} config
     */
    constructor({ swUrl, env = {} }) {
        this.#swUrl = swUrl;
        this.#env = {
            get window() {
                return env.window ?? globalThis.window;
            },
            get navigator() {
                return env.navigator ?? globalThis.navigator;
            },
            get Notification() {
                return env.Notification ?? globalThis.Notification;
            },
        };
    }

    /**
     * Register the extension's scoped Service Worker when supported.
     * Safe to call on startup; failures degrade gracefully to the Window API.
     *
     * @returns {Promise<boolean>}
     */
    async registerServiceWorker() {
        const win = this.#env.window;
        const nav = this.#env.navigator;

        if (!win?.isSecureContext || !nav?.serviceWorker || typeof nav.serviceWorker.register !== 'function') {
            return false;
        }

        try {
            const registration = await nav.serviceWorker.register(this.#swUrl);
            this.#swRegistration = await waitForActiveWorker(registration);
            this.#swError = null;
            return Boolean(this.#swRegistration?.active);
        } catch (error) {
            this.#swRegistration = null;
            this.#swError = error instanceof Error ? error.message : String(error);
            console.warn('[Turn Notify] Scoped Service Worker registration failed; falling back to Window Notification API:', error);
            return false;
        }
    }

    /**
     * Inspect current browser capability, secure context, permission, and delivery path.
     */
    getStatus() {
        const win = this.#env.window;
        const NotificationCtor = this.#env.Notification;

        if (!NotificationCtor) {
            return {
                state: 'unsupported',
                deliveryMode: 'none',
                canNotify: false,
                swError: this.#swError,
            };
        }

        if (win && win.isSecureContext === false) {
            return {
                state: 'insecure',
                deliveryMode: 'none',
                canNotify: false,
                swError: this.#swError,
            };
        }

        const permission = NotificationCtor.permission;
        const deliveryMode = this.#swRegistration?.active ? 'service_worker' : 'window_api';

        return {
            state: permission, // 'default' | 'granted' | 'denied'
            deliveryMode: permission === 'granted' ? deliveryMode : 'none',
            canNotify: permission === 'granted',
            swError: this.#swError,
        };
    }

    /**
     * Request browser notification permission. Must only be invoked inside a user gesture.
     *
     * @returns {Promise<NotificationPermission | 'unsupported' | 'insecure'>}
     */
    async requestPermission() {
        const status = this.getStatus();
        if (status.state === 'unsupported' || status.state === 'insecure') {
            return status.state;
        }

        const NotificationCtor = this.#env.Notification;
        if (NotificationCtor.permission === 'granted') {
            if (!this.#swRegistration?.active) {
                await this.registerServiceWorker();
            }
            return 'granted';
        }

        const result = await NotificationCtor.requestPermission();
        if (result === 'granted' && !this.#swRegistration?.active) {
            await this.registerServiceWorker();
        }
        return result;
    }

    /**
     * Apply the same away rules to completed turns and delayed tests.
     * @param {ReturnType<typeof normalizeSettings>} settings
     * @param {{ name?: string, mes?: string } | null} message
     * @param {{ url?: string, isTest?: boolean }} meta
     * @param {Document} [doc]
     */
    async notifyIfAway(settings, message, meta, doc = globalThis.document) {
        if (!settings.enabled) {
            return { delivered: false, reason: 'disabled' };
        }
        if (!isUserAway(settings.triggerMode, doc)) {
            return { delivered: false, reason: isUserActive(doc) ? 'active' : 'visible_unfocused' };
        }

        return this.notify(formatNotificationPayload(settings, message, meta));
    }

    /**
     * Dispatch a notification using the scoped Service Worker when active,
     * falling back automatically to the Window Notification API.
     *
     * @param {{ title: string, options: NotificationOptions }} payload
     * @returns {Promise<{ delivered: boolean, via?: 'service_worker' | 'window_api', reason?: string }>}
     */
    async notify(payload) {
        const status = this.getStatus();
        if (!status.canNotify) {
            return { delivered: false, reason: status.state };
        }

        const { title, options } = payload;

        // Primary path: Scoped Service Worker (required on Android Chrome, better click-to-focus).
        if (this.#swRegistration?.active && typeof this.#swRegistration.showNotification === 'function') {
            try {
                await this.#swRegistration.showNotification(title, options);
                return { delivered: true, via: 'service_worker' };
            } catch (error) {
                console.warn('[Turn Notify] Service Worker showNotification() failed; attempting fallback:', error);
            }
        }

        // Fallback path: Window Notification API.
        try {
            const NotificationCtor = this.#env.Notification;
            const win = this.#env.window;
            const instance = new NotificationCtor(title, options);

            this.#activeWindowNotifications.add(instance);
            instance.onclose = () => {
                this.#activeWindowNotifications.delete(instance);
            };
            instance.onclick = () => {
                try {
                    win?.focus?.();
                } finally {
                    instance.close?.();
                    this.#activeWindowNotifications.delete(instance);
                }
            };

            return { delivered: true, via: 'window_api' };
        } catch (error) {
            console.error('[Turn Notify] Failed to display notification:', error);
            return {
                delivered: false,
                reason: error instanceof Error ? error.message : String(error),
            };
        }
    }

    /** Leaving fullscreen can uncover this tab without returning focus to it. */
    async dismissOnReturn(settings, doc = globalThis.document) {
        if (settings.autoDismiss && isUserActive(doc)) {
            await this.dismissAll();
        }
    }

    /** Dismiss any active notifications created by this extension. */
    async dismissAll() {
        for (const instance of Array.from(this.#activeWindowNotifications)) {
            try {
                instance.close?.();
            } catch {
                // Ignore already-closed notification instances.
            }
            this.#activeWindowNotifications.delete(instance);
        }

        if (this.#swRegistration && typeof this.#swRegistration.getNotifications === 'function') {
            try {
                const notifications = await this.#swRegistration.getNotifications();
                for (const notification of notifications) {
                    if (notification.tag === NOTIFICATION_TAG || notification.tag === TEST_NOTIFICATION_TAG) {
                        notification.close?.();
                    }
                }
            } catch {
                // Ignore browser-specific getNotifications restrictions.
            }
        }
    }
}
