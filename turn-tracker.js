/**
 * Pure turn-completion state machine for SillyTavern generation events.
 *
 * Tracks active assistant generations and decides when a completed model turn
 * should trigger a notification. Immune to relative ordering differences
 * between MESSAGE_RECEIVED and GENERATION_ENDED, while filtering out quiet
 * helper prompts, dry runs, impersonate drafts, greetings, slash commands,
 * API errors, and manually stopped generations.
 */

export const DEFAULT_GRACE_WINDOW_MS = 2000;

const IGNORED_GENERATION_TYPES = new Set([
    'quiet',
    'impersonate',
]);

const IGNORED_MESSAGE_TYPES = new Set([
    'first_message',
    'command',
]);

export class TurnTracker {
    #seq = 0;
    #activeTurn = null;
    #lastEndedTurn = null;
    #graceWindowMs;
    #now;

    /**
     * @param {{ graceWindowMs?: number, now?: () => number }} [options]
     */
    constructor({ graceWindowMs = DEFAULT_GRACE_WINDOW_MS, now = () => Date.now() } = {}) {
        this.#graceWindowMs = graceWindowMs;
        this.#now = now;
    }

    /**
     * Handle SillyTavern's GENERATION_STARTED event.
     *
     * @param {string} [type]
     * @param {Record<string, any>} [options]
     * @param {boolean} [dryRun]
     * @returns {{ tracked: boolean, reason?: string }}
     */
    onGenerationStarted(type, options = {}, dryRun = false) {
        if (dryRun === true) {
            return { tracked: false, reason: 'dry_run' };
        }

        const normalizedType = typeof type === 'string' && type.length > 0 ? type : 'normal';

        if (IGNORED_GENERATION_TYPES.has(normalizedType)) {
            return { tracked: false, reason: `ignored_type:${normalizedType}` };
        }

        if (options && Boolean(options.quiet_prompt)) {
            return { tracked: false, reason: 'quiet_prompt' };
        }

        this.#activeTurn = {
            seq: ++this.#seq,
            type: normalizedType,
            startedAt: this.#now(),
            stopped: false,
            notified: false,
        };
        this.#lastEndedTurn = null;

        return { tracked: true };
    }

    /**
     * Handle SillyTavern's GENERATION_STOPPED event (user clicked Stop).
     */
    onGenerationStopped() {
        if (this.#activeTurn) {
            this.#activeTurn.stopped = true;
            return;
        }

        if (this.#lastEndedTurn && this.#isWithinGraceWindow(this.#lastEndedTurn)) {
            this.#lastEndedTurn.stopped = true;
        }
    }

    /**
     * Handle SillyTavern's GENERATION_ENDED event.
     */
    onGenerationEnded() {
        if (!this.#activeTurn) {
            return;
        }

        this.#lastEndedTurn = {
            ...this.#activeTurn,
            endedAt: this.#now(),
        };
        this.#activeTurn = null;
    }

    /**
     * Handle SillyTavern's MESSAGE_RECEIVED event.
     *
     * @param {number} messageId
     * @param {string} [type]
     * @param {{ is_user?: boolean, is_system?: boolean, name?: string, mes?: string } | null} [message]
     * @returns {{ shouldNotify: boolean, reason?: string, turnType?: string }}
     */
    onMessageReceived(messageId, type, message) {
        if (typeof messageId !== 'number' || messageId < 0) {
            return { shouldNotify: false, reason: 'invalid_message_id' };
        }

        if (typeof type === 'string' && IGNORED_MESSAGE_TYPES.has(type)) {
            return { shouldNotify: false, reason: `ignored_message_type:${type}` };
        }

        if (!message || message.is_user === true || message.is_system === true) {
            return { shouldNotify: false, reason: 'non_assistant_message' };
        }

        const turn = this.#resolveMatchingTurn();
        if (!turn) {
            return { shouldNotify: false, reason: 'no_active_turn' };
        }

        if (turn.stopped) {
            return { shouldNotify: false, reason: 'generation_stopped' };
        }

        if (turn.notified) {
            return { shouldNotify: false, reason: 'already_notified' };
        }

        turn.notified = true;
        return {
            shouldNotify: true,
            turnType: turn.type,
        };
    }

    /**
     * Handle SillyTavern's CHAT_CHANGED event.
     */
    reset() {
        this.#activeTurn = null;
        this.#lastEndedTurn = null;
    }

    /**
     * Snapshot for debugging/testing.
     */
    getState() {
        return {
            activeTurn: this.#activeTurn ? { ...this.#activeTurn } : null,
            lastEndedTurn: this.#lastEndedTurn ? { ...this.#lastEndedTurn } : null,
        };
    }

    #resolveMatchingTurn() {
        if (this.#activeTurn) {
            return this.#activeTurn;
        }

        if (this.#lastEndedTurn) {
            if (this.#isWithinGraceWindow(this.#lastEndedTurn)) {
                return this.#lastEndedTurn;
            }
            this.#lastEndedTurn = null;
        }

        return null;
    }

    #isWithinGraceWindow(endedTurn) {
        return (this.#now() - endedTurn.endedAt) <= this.#graceWindowMs;
    }
}
