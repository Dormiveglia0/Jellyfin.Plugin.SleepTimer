import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const client = readFileSync(
    join(root, 'Jellyfin.Plugin.SleepTimer', 'Web', 'client.js'),
    'utf8');
const css = readFileSync(
    join(root, 'Jellyfin.Plugin.SleepTimer', 'Web', 'client.css'),
    'utf8');

const menuSource = client.slice(
    client.indexOf('    function createMenuEntry'),
    client.indexOf('    function ensureSettingsMenuEntries'));
assert.match(menuSource, /actionSheetMenuItem/,
    'Sleep Timer must inherit the native player-settings row geometry.');
assert.match(menuSource, /event\.stopPropagation\(\)/,
    'The injected row must not reach Jellyfin\'s delegated unknown-item handler.');
assert.doesNotMatch(menuSource, /sleepTimerPluginMenuSecondary/,
    'The player-settings row must stay on one line.');
assert.match(menuSource, /sleepTimerPluginSettingsSheet/,
    'The player-settings sheet needs the narrow-viewport containment class.');
assert.match(menuSource, /fitSettingsSheetAfterInsertion\(sheet, previousLayout\)/,
    'The sheet position must be corrected after the timer row changes its size.');

const sheetRule = css.match(
    /\.dialog\.actionSheet\.sleepTimerPluginSettingsSheet\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body;
assert.ok(sheetRule, 'The player-settings sheet needs a scoped containment rule.');
assert.match(sheetRule, /max-inline-size:\s*calc\(100dvw/,
    'The settings sheet must not exceed the dynamic viewport width.');
assert.match(sheetRule, /max-block-size:\s*calc\(100dvh/,
    'The settings sheet must not exceed the dynamic viewport height.');
assert.match(sheetRule, /overflow:\s*hidden\s*!important;/,
    'Overflowing theme content must stay inside the settings sheet.');
assert.match(css,
    /\.sleepTimerPluginSettingsSheet \.actionSheetContent,[\s\S]*?width:\s*100%\s*!important;/,
    'The settings content must continue to fill the contained sheet.');
assert.match(css,
    /\.sleepTimerPluginSettingsSheet \.actionSheetScroller\s*\{\s*overflow-x:\s*hidden\s*!important;\s*overflow-y:\s*hidden\s*!important;/,
    'The compact player-settings menu must not fall back to a scrollbar.');
assert.doesNotMatch(css,
    /\.sleepTimerPluginSettingsSheet \.actionSheetScroller\s*\{\s*overflow-x:[^}]*overflow-y:\s*auto/,
    'The player-settings menu must not use scrolling as its overflow fix.');
assert.match(css,
    /\.sleepTimerPluginSettingsSheet\.sleepTimerPluginSettingsSheetCompact \.actionSheetMenuItem\s*\{[\s\S]*?--sleep-timer-settings-row-height/,
    'Short screens need one uniform computed row height for every native option.');

const positioningSource = client.slice(
    client.indexOf('    function compactSettingsSheetRows'),
    client.indexOf('    function createMenuEntry'));
const createPositioningFunctions = new Function(
    'window', 'actionSheetIsVisible',
    `"use strict";\n${positioningSource}\nreturn { compactSettingsSheetRows, adjustSettingsSheetPosition };`);
const positionedSheet = {
    style: { left: '23px', top: '506px' },
    getBoundingClientRect: () => ({
        left: 23,
        right: 365,
        top: 506,
        bottom: 760
    })
};
const positioningFunctions = createPositioningFunctions({
    innerWidth: 358,
    innerHeight: 740,
    visualViewport: {
        offsetLeft: 0,
        offsetTop: 0,
        width: 358,
        height: 740
    }
}, () => true);
positioningFunctions.adjustSettingsSheetPosition(positionedSheet, {
    right: 345,
    bottom: 720,
    inlineLeft: '23px',
    inlineTop: '506px'
});
assert.equal(positionedSheet.style.left, '8px',
    'A widened settings sheet must be shifted back inside the viewport.');
assert.equal(positionedSheet.style.top, '466px',
    'The original bottom edge must be preserved after inserting a row.');

const compactClasses = new Set();
const compactProperties = new Map();
const compactRows = Array.from({ length: 6 }, () => ({
    getBoundingClientRect: () => ({ height: 56 })
}));
const compactScroller = {
    clientHeight: 314,
    scrollHeight: 336,
    querySelectorAll: () => compactRows
};
const compactSheet = {
    classList: {
        add: (name) => compactClasses.add(name),
        remove: (name) => compactClasses.delete(name)
    },
    style: {
        removeProperty: (name) => compactProperties.delete(name),
        setProperty: (name, value) => compactProperties.set(name, value)
    },
    querySelector: (selector) => selector === '.actionSheetScroller'
        ? compactScroller
        : null
};
positioningFunctions.compactSettingsSheetRows(compactSheet);
assert.equal(
    compactProperties.get('--sleep-timer-settings-row-height'),
    '52.16px',
    'Six settings rows must be uniformly compacted to the available short-screen height.');
assert.equal(compactClasses.has('sleepTimerPluginSettingsSheetCompact'), true,
    'The compact layout class must be enabled only when the rows do not fit.');

assert.match(client,
    /type="text" inputmode="numeric" pattern="\[0-9\]\*"[^>]*enterkeyhint="done"/,
    'Custom duration must request the mobile numeric keyboard without number spinners.');
assert.doesNotMatch(client, /is="emby-input"/,
    'Customized built-in emby-input initialization breaks dynamically inserted inputs.');
assert.match(css, /#sleepTimerPluginMinutes:focus[\s\S]*?outline: none !important;/,
    'The input must suppress the browser/theme default focus outline.');

const focusRule = css.match(
    /\.sleepTimerPluginInputShell:focus-within\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body;
assert.ok(focusRule, 'The input shell needs a focus treatment.');
assert.doesNotMatch(focusRule, /,\s*(?:inset\s+)?(?:-?\d|\.)/,
    'The input focus treatment must be a single ring, not stacked rings.');

const presetRule = css.match(
    /\.sleepTimerPluginPreset\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body;
assert.ok(presetRule, 'Preset buttons need a dedicated layout rule.');
assert.match(presetRule, /justify-content:\s*center\s*!important;/,
    'Preset values must be horizontally centered even under custom Jellyfin themes.');
assert.match(presetRule, /text-align:\s*center\s*!important;/,
    'Preset labels must retain centered text alignment.');

const presetFormatter = client.slice(
    client.indexOf('    function formatPreset'),
    client.indexOf('    function actionLabel'));
assert.match(presetFormatter, /text\('minutePreset',\s*\{ value: minutes \}\)/,
    'Every preset must use one minute-based label format.');
assert.doesNotMatch(presetFormatter, /hour|\/\s*60/,
    'Preset labels must not switch to hour-based wording.');

assert.doesNotMatch(client, /runClientFailsafe|failsafeTimerId/,
    'The browser must not expire a server-owned timer using wall-clock time.');
assert.match(client, /document\.addEventListener\('pause', handlePlaybackStateChange, true\)/,
    'Pause events must freeze the locally rendered countdown immediately.');

const transitionSource = client.slice(
    client.indexOf('    function actionSheetIsVisible'),
    client.indexOf('    function markPlayerSettingsOpen'));

class FakeHTMLElement {}

function createHarness({ closeOnBack = true, initiallyVisible = true } = {}) {
    let visible = initiallyVisible;
    let inert = false;
    let historyCalls = 0;
    let blurCalls = 0;
    let dialogCalls = 0;
    let toastCalls = 0;
    let nextId = 1;
    const frames = new Map();
    const timers = new Map();
    const listeners = new Map();

    const focusTarget = {
        blur() {
            blurCalls += 1;
            document.activeElement = null;
        }
    };
    const sheet = Object.assign(new FakeHTMLElement(), {
        isConnected: true,
        classList: { contains: () => false },
        getClientRects: () => visible ? [{ width: 320, height: 400 }] : [],
        contains: (element) => element === focusTarget,
        hasAttribute: (name) => name === 'inert' && inert,
        setAttribute: (name) => {
            if (name === 'inert') inert = true;
        },
        removeAttribute: (name) => {
            if (name === 'inert') inert = false;
        },
        addEventListener(name, listener, options) {
            const entries = listeners.get(name) || [];
            entries.push({ listener, once: Boolean(options?.once) });
            listeners.set(name, entries);
        },
        removeEventListener(name, listener) {
            listeners.set(name,
                (listeners.get(name) || []).filter((entry) => entry.listener !== listener));
        },
        dispatch(name) {
            const entries = [...(listeners.get(name) || [])];
            for (const entry of entries) {
                if (entry.once) sheet.removeEventListener(name, entry.listener);
                entry.listener();
            }
        }
    });
    const button = Object.assign(new FakeHTMLElement(), {
        closest: (selector) => selector === '.actionSheet' ? sheet : null
    });
    const state = {
        pendingDialogOpen: false,
        expectedActionSheetCloseUntil: 0,
        settingsButton: null
    };
    const document = {
        activeElement: focusTarget,
        contains: () => false,
        querySelectorAll: (selector) => selector === '.actionSheet' ? [sheet] : []
    };
    const window = {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
        requestAnimationFrame(callback) {
            const id = nextId++;
            frames.set(id, callback);
            return id;
        },
        cancelAnimationFrame: (id) => frames.delete(id),
        setTimeout(callback) {
            const id = nextId++;
            timers.set(id, callback);
            return id;
        },
        clearTimeout: (id) => timers.delete(id),
        history: {
            back() {
                historyCalls += 1;
                if (closeOnBack) {
                    window.requestAnimationFrame(() => {
                        visible = false;
                        sheet.dispatch('close');
                    });
                }
            }
        }
    };
    const warnings = [];
    const fakeConsole = { warn: (...args) => warnings.push(args) };
    const createFunctions = new Function(
        'state', 'window', 'document', 'HTMLElement', 'showDialog', 'showToast',
        'text', 'console',
        `"use strict";\n${transitionSource}\nreturn { actionSheetIsVisible, openDialogFromSettings };`);
    const functions = createFunctions(
        state,
        window,
        document,
        FakeHTMLElement,
        () => {
            assert.equal(visible, false, 'Dialog opened while native settings was visible.');
            dialogCalls += 1;
        },
        () => { toastCalls += 1; },
        (key) => key,
        fakeConsole);

    function flushFrames(limit = 20) {
        let runs = 0;
        while (frames.size && runs < limit) {
            const [id, callback] = frames.entries().next().value;
            frames.delete(id);
            callback();
            runs += 1;
        }
        assert.ok(runs < limit, 'Animation-frame polling did not settle.');
    }

    function runTimers() {
        const pending = [...timers.values()];
        timers.clear();
        pending.forEach((callback) => callback());
    }

    return {
        button,
        functions,
        state,
        flushFrames,
        runTimers,
        metrics: () => ({
            historyCalls,
            blurCalls,
            dialogCalls,
            toastCalls,
            inert,
            visible,
            warnings
        })
    };
}

{
    const harness = createHarness();
    harness.functions.openDialogFromSettings(harness.button);
    harness.functions.openDialogFromSettings(harness.button);
    assert.equal(harness.metrics().historyCalls, 1,
        'Repeated taps must not trigger multiple history transitions.');
    assert.equal(harness.metrics().dialogCalls, 0,
        'Dialog must wait for the native settings sheet to close.');
    assert.equal(harness.metrics().blurCalls, 1,
        'Focus must leave the closing native settings sheet.');
    assert.equal(harness.metrics().inert, true,
        'Closing native settings must become non-interactive immediately.');

    harness.flushFrames();
    assert.equal(harness.metrics().dialogCalls, 1,
        'Dialog must open exactly once after native settings closes.');
    assert.equal(harness.metrics().toastCalls, 0);
    assert.equal(harness.metrics().inert, false);
    assert.equal(harness.state.pendingDialogOpen, false);
}

{
    const harness = createHarness({ closeOnBack: false });
    harness.functions.openDialogFromSettings(harness.button);
    harness.runTimers();
    assert.equal(harness.metrics().dialogCalls, 0,
        'Dialog must not overlap a native settings sheet that failed to close.');
    assert.equal(harness.metrics().toastCalls, 1,
        'A failed settings transition must be reported.');
    assert.equal(harness.metrics().inert, false,
        'A failed transition must restore the native settings sheet.');
    assert.equal(harness.state.pendingDialogOpen, false);
}

{
    const harness = createHarness({ initiallyVisible: false });
    harness.functions.openDialogFromSettings(harness.button);
    assert.equal(harness.metrics().historyCalls, 0);
    assert.equal(harness.metrics().dialogCalls, 1);
}

const showDialogSource = client.slice(
    client.indexOf('    function showDialog'),
    client.indexOf('    function closeDialog'));
assert.match(showDialogSource, /sleepTimerPluginTitleIcon/,
    'The dialog header should include a title icon.');
assert.match(showDialogSource, /dialog\.focus\(\{ preventScroll: true \}\)/,
    'Opening the dialog must focus the dialog container instead of the close button.');
assert.doesNotMatch(showDialogSource, /closeButton\.focus\(/,
    'The close button must not receive initial focus on dialog open.');
assert.match(css, /\.sleepTimerPluginDialog:focus\s*\{\s*outline:\s*none;\s*\}/,
    'The dialog container must suppress the focus ring when focused programmatically.');

const renderStatusSource = client.slice(
    client.indexOf('    function renderDialogStatus'),
    client.indexOf('    function updateDialogBusyState'));
assert.match(renderStatusSource, /sleepTimerPluginStatusBadge/,
    'The active status card must render the running/paused status badge.');
assert.match(renderStatusSource, /text\('statusPaused'\)/,
    'The status badge must show the paused label when playback is paused.');
assert.match(renderStatusSource, /text\('statusRunning'\)/,
    'The status badge must show the running label when playback is active.');

console.log('Client UI regression checks passed.');
