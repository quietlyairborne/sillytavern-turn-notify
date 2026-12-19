/**
 * SillyTavern Turn Notify — Main Extension Entry Point.
 *
 * Sends a browser notification when the model finishes a reply turn while the
 * user is away from the SillyTavern page.
 */

import { TurnTracker } from './turn-tracker.js';
import {
    MODULE_NAME,
    DEFAULT_CUSTOM_MESSAGE,
    normalizeSettings,
    formatNotificationPayload,
    TurnNotifier,
} from './notifier.js';

let initialized = false;
const AWAY_TEST_DELAY_MS = 10_000;

/**
 * Derive the extension folder path relative to `/scripts/extensions/` from
 * `import.meta.url`, so template loading works regardless of install scope or
 * renamed repository folders.
 *
 * @returns {string}
 */
function getExtensionFolderPath() {
    const { pathname } = new URL(import.meta.url);
    const marker = '/scripts/extensions/';
    const markerIndex = pathname.indexOf(marker);

    if (markerIndex !== -1) {
        const relativePath = pathname.slice(markerIndex + marker.length);
        const lastSlash = relativePath.lastIndexOf('/');
        if (lastSlash > 0) {
            return decodeURIComponent(relativePath.slice(0, lastSlash));
        }
    }

    const segments = pathname.split('/').filter(Boolean);
    const thirdPartyIndex = segments.indexOf('third-party');
    if (thirdPartyIndex !== -1 && segments.length - 1 > thirdPartyIndex) {
        return decodeURIComponent(segments.slice(thirdPartyIndex, -1).join('/'));
    }

    return 'third-party/sillytavern-turn-notify';
}

/**
 * Retrieve and normalize persisted settings from SillyTavern's context.
 *
 * @param {ReturnType<typeof SillyTavern.getContext>} context
 */
function getSettings(context) {
    if (!context.extensionSettings[MODULE_NAME]) {
        context.extensionSettings[MODULE_NAME] = normalizeSettings(null);
    } else {
        Object.assign(
            context.extensionSettings[MODULE_NAME],
            normalizeSettings(context.extensionSettings[MODULE_NAME]),
        );
    }
    return context.extensionSettings[MODULE_NAME];
}

/**
 * Load settings.html via SillyTavern's template renderer, falling back to a
 * relative fetch if needed.
 *
 * @param {ReturnType<typeof SillyTavern.getContext>} context
 * @returns {Promise<string>}
 */
async function loadSettingsMarkup(context) {
    if (typeof context.renderExtensionTemplateAsync === 'function') {
        try {
            return await context.renderExtensionTemplateAsync(getExtensionFolderPath(), 'settings');
        } catch (error) {
            console.warn('[Turn Notify] renderExtensionTemplateAsync failed; falling back to direct fetch:', error);
        }
    }

    const response = await fetch(new URL('./settings.html', import.meta.url));
    if (!response.ok) {
        throw new Error(`Failed to load settings.html (${response.status})`);
    }
    return response.text();
}

/**
 * Update the live preview text in the settings drawer.
 *
 * @param {HTMLElement} root
 * @param {ReturnType<typeof normalizeSettings>} settings
 */
function renderPreviewHint(root, settings) {
    const hintEl = root.querySelector('#turn_notify_preview_hint');
    if (!hintEl) return;

    const sampleMessage = {
        name: 'Character',
        mes: 'She sets the lantern down and smiles across the table.',
    };
    const { title, options } = formatNotificationPayload(settings, sampleMessage);
    hintEl.textContent = `Preview: ${title} — ${options.body}`;
}

/**
 * Render the permission / secure-context status banner and action buttons.
 *
 * @param {HTMLElement} root
 * @param {TurnNotifier} notifier
 */
function renderStatusBanner(root, notifier) {
    const banner = root.querySelector('#turn_notify_status_banner');
    const icon = root.querySelector('#turn_notify_status_icon');
    const titleEl = root.querySelector('#turn_notify_status_title');
    const detailEl = root.querySelector('#turn_notify_status_detail');
    const requestBtn = root.querySelector('#turn_notify_request_btn');
    const testBtn = root.querySelector('#turn_notify_test_btn');
    const awayTestBtn = root.querySelector('#turn_notify_away_test_btn');

    if (!banner || !icon || !titleEl || !detailEl || !requestBtn || !testBtn) {
        return;
    }

    const status = notifier.getStatus();
    testBtn.disabled = !status.canNotify;
    if (awayTestBtn) awayTestBtn.disabled = !status.canNotify;
    banner.classList.remove(
        'turn-notify-status--neutral',
        'turn-notify-status--ok',
        'turn-notify-status--warn',
        'turn-notify-status--error',
    );

    if (status.state === 'granted') {
        const modeLabel = status.deliveryMode === 'service_worker' ? 'Service Worker' : 'Browser API';
        banner.classList.add('turn-notify-status--ok');
        icon.className = 'fa-solid fa-circle-check';
        titleEl.textContent = `Notifications allowed (${modeLabel})`;
        detailEl.textContent = 'Do Not Disturb can hide banners during fullscreen video.';
        requestBtn.hidden = true;
    } else if (status.state === 'default') {
        banner.classList.add('turn-notify-status--warn');
        icon.className = 'fa-solid fa-bell';
        titleEl.textContent = 'Browser permission required';
        detailEl.textContent = 'Click "Enable Browser Notifications" below to allow alerts.';
        requestBtn.hidden = false;
        requestBtn.disabled = false;
    } else if (status.state === 'denied') {
        banner.classList.add('turn-notify-status--error');
        icon.className = 'fa-solid fa-bell-slash';
        titleEl.textContent = 'Notifications blocked in browser settings';
        detailEl.textContent = 'Allow notifications for this site in your browser address bar or site settings, then return to this tab.';
        requestBtn.hidden = true;
    } else if (status.state === 'insecure') {
        banner.classList.add('turn-notify-status--error');
        icon.className = 'fa-solid fa-lock-open';
        titleEl.textContent = 'Requires HTTPS or localhost';
        detailEl.textContent = 'Browsers block notifications on plain HTTP LAN addresses. Use localhost, 127.0.0.1, or HTTPS.';
        requestBtn.hidden = true;
    } else {
        banner.classList.add('turn-notify-status--error');
        icon.className = 'fa-solid fa-triangle-exclamation';
        titleEl.textContent = 'Browser notifications unsupported';
        detailEl.textContent = 'This browser does not expose the Notifications API (for example, regular iOS Safari tabs).';
        requestBtn.hidden = true;
    }
}

/** Test the real away rules after the user has time to switch tabs or enter fullscreen. */
function bindAwayTest(root, notifier) {
    const button = root.querySelector('#turn_notify_away_test_btn');
    const hint = root.querySelector('#turn_notify_away_test_result');
    if (!button || !hint) return;

    const idleLabel = button.textContent;
    let timer = null;
    button.addEventListener('click', () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
            button.textContent = idleLabel;
            hint.textContent = 'Test canceled.';
            return;
        }

        button.textContent = 'Cancel test';
        hint.textContent = 'Switch to your video now. The test will use your “Notify when” setting in 10 seconds.';
        timer = setTimeout(async () => {
            timer = null;
            button.textContent = idleLabel;
            const settings = getSettings(SillyTavern.getContext());
            // Never include chat content in a test scheduled for another screen.
            const result = await notifier.notifyIfAway(settings, null, { isTest: true, url: window.location.href });
            if (result.delivered) {
                hint.textContent = 'Test sent to the browser. No banner? Check fullscreen Do Not Disturb and browser banners in system settings.';
            } else if (result.reason === 'visible_unfocused') {
                hint.textContent = 'Test skipped. SillyTavern was still visible. Choose “Tab is hidden or window is unfocused” for separate windows.';
            } else if (result.reason === 'active') {
                hint.textContent = 'Test skipped. SillyTavern was still in focus.';
            } else if (result.reason === 'disabled') {
                hint.textContent = 'Test skipped. Turn Notify is disabled.';
            } else {
                hint.textContent = 'The browser could not send the test. Check notification permissions.';
            }
        }, AWAY_TEST_DELAY_MS);
    });
}

/**
 * Mount and bind the extension's inline settings drawer.
 *
 * @param {ReturnType<typeof SillyTavern.getContext>} context
 * @param {TurnNotifier} notifier
 * @returns {Promise<HTMLElement | null>}
 */
async function mountSettingsUI(context, notifier) {
    const container = document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');

    if (!container) {
        console.warn('[Turn Notify] Could not find SillyTavern extensions settings container.');
        return null;
    }

    const existing = document.getElementById('turn_notify_settings');
    if (existing) {
        existing.remove();
    }

    const html = await loadSettingsMarkup(context);
    const wrapper = document.createElement('div');
    wrapper.innerHTML = html.trim();
    const root = wrapper.firstElementChild;
    if (!root) {
        return null;
    }

    container.appendChild(root);

    const settings = getSettings(context);

    const enabledEl = root.querySelector('#turn_notify_enabled');
    const privacyEl = root.querySelector('#turn_notify_privacy_mode');
    const customMsgEl = root.querySelector('#turn_notify_custom_message');
    const triggerEl = root.querySelector('#turn_notify_trigger_mode');
    const autoDismissEl = root.querySelector('#turn_notify_auto_dismiss');
    const silentEl = root.querySelector('#turn_notify_silent');
    const requestBtn = root.querySelector('#turn_notify_request_btn');
    const testBtn = root.querySelector('#turn_notify_test_btn');

    // Hydrate initial control values.
    enabledEl.checked = settings.enabled;
    privacyEl.value = settings.privacyMode;
    customMsgEl.value = settings.customMessage;
    triggerEl.value = settings.triggerMode;
    autoDismissEl.checked = settings.autoDismiss;
    silentEl.checked = settings.silent;

    renderPreviewHint(root, settings);
    renderStatusBanner(root, notifier);

    const save = () => {
        context.saveSettingsDebounced?.();
    };

    enabledEl.addEventListener('change', async () => {
        const current = getSettings(context);
        current.enabled = enabledEl.checked;
        save();

        if (current.enabled && notifier.getStatus().state === 'default') {
            await notifier.requestPermission();
            renderStatusBanner(root, notifier);
        }
    });

    privacyEl.addEventListener('change', () => {
        const current = getSettings(context);
        current.privacyMode = privacyEl.value;
        renderPreviewHint(root, current);
        save();
    });

    customMsgEl.addEventListener('input', () => {
        const current = getSettings(context);
        current.customMessage = customMsgEl.value;
        renderPreviewHint(root, current);
        save();
    });

    customMsgEl.addEventListener('blur', () => {
        const current = getSettings(context);
        if (!current.customMessage.trim()) {
            current.customMessage = DEFAULT_CUSTOM_MESSAGE;
            customMsgEl.value = current.customMessage;
            renderPreviewHint(root, current);
            save();
        }
    });

    triggerEl.addEventListener('change', () => {
        const current = getSettings(context);
        current.triggerMode = triggerEl.value;
        save();
    });

    autoDismissEl.addEventListener('change', () => {
        const current = getSettings(context);
        current.autoDismiss = autoDismissEl.checked;
        save();
    });

    silentEl.addEventListener('change', () => {
        const current = getSettings(context);
        current.silent = silentEl.checked;
        save();
    });

    requestBtn.addEventListener('click', async () => {
        requestBtn.disabled = true;
        try {
            await notifier.requestPermission();
        } finally {
            renderStatusBanner(root, notifier);
        }
    });

    testBtn.addEventListener('click', async () => {
        const current = getSettings(context);
        const lastMessage = findLastAssistantMessage(context.chat);
        const payload = formatNotificationPayload(current, lastMessage, {
            url: window.location.href,
            isTest: true,
        });
        await notifier.notify(payload);
    });
    bindAwayTest(root, notifier);

    // React live when user changes site notification permission from browser UI.
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        try {
            const permStatus = await navigator.permissions.query({ name: 'notifications' });
            permStatus.addEventListener('change', async () => {
                if (permStatus.state === 'granted') {
                    await notifier.registerServiceWorker();
                }
                renderStatusBanner(root, notifier);
            });
        } catch {
            // Permissions API query for notifications is optional across browsers.
        }
    }

    return root;
}

/**
 * Find the most recent assistant message in the current chat for realistic test previews.
 *
 * @param {Array<Record<string, any>> | undefined} chat
 */
function findLastAssistantMessage(chat) {
    if (!Array.isArray(chat)) {
        return null;
    }

    for (let i = chat.length - 1; i >= 0; i -= 1) {
        const msg = chat[i];
        if (msg && !msg.is_user && !msg.is_system) {
            return msg;
        }
    }
    return null;
}

async function init() {
    if (initialized) {
        return;
    }
    initialized = true;

    if (typeof SillyTavern === 'undefined' || typeof SillyTavern.getContext !== 'function') {
        console.error('[Turn Notify] SillyTavern.getContext() is unavailable.');
        return;
    }

    const context = SillyTavern.getContext();
    const { eventSource, event_types } = context;

    const tracker = new TurnTracker();
    const notifier = new TurnNotifier({
        swUrl: new URL('./sw.js', import.meta.url).href,
    });

    await notifier.registerServiceWorker();

    let settingsRoot = null;
    try {
        settingsRoot = await mountSettingsUI(context, notifier);
    } catch (error) {
        console.error('[Turn Notify] Failed to mount settings UI:', error);
    }

    // Wire SillyTavern generation & chat lifecycle events.
    eventSource.on(event_types.GENERATION_STARTED, (type, options, dryRun) => {
        tracker.onGenerationStarted(type, options, dryRun);
    });

    eventSource.on(event_types.GENERATION_STOPPED, () => {
        tracker.onGenerationStopped();
    });

    eventSource.on(event_types.GENERATION_ENDED, () => {
        tracker.onGenerationEnded();
    });

    eventSource.on(event_types.CHAT_CHANGED, () => {
        tracker.reset();
        notifier.dismissAll();
    });

    eventSource.on(event_types.MESSAGE_RECEIVED, async (messageId, type) => {
        const liveContext = SillyTavern.getContext();
        const message = Array.isArray(liveContext.chat) ? liveContext.chat[messageId] ?? null : null;
        const decision = tracker.onMessageReceived(messageId, type, message);

        if (!decision.shouldNotify) {
            return;
        }

        const settings = getSettings(liveContext);
        await notifier.notifyIfAway(settings, message, { url: window.location.href });
    });

    // Auto-dismiss notifications and refresh permission badge when returning to page.
    const onPageReturn = () => {
        if (settingsRoot) {
            renderStatusBanner(settingsRoot, notifier);
        }

        notifier.dismissOnReturn(getSettings(SillyTavern.getContext()));
    };

    document.addEventListener('visibilitychange', onPageReturn);
    window.addEventListener('focus', onPageReturn);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        init();
    }, { once: true });
} else {
    init();
}
