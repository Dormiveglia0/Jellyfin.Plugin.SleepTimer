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
assert.match(menuSource, /openSubmenuInSheet\(sheet, inheritedClasses\)/,
    'Clicking Sleep Timer must open the submenu in-place inside the native settings sheet.');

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
    client.indexOf('    function createNativeRowButton'));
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
    hidden: false,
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
        remove: (name) => compactClasses.delete(name),
        contains: (name) => compactClasses.has(name)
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

assert.match(client, /presetMinutes:\s*\[15,\s*30,\s*60\]/,
    'Default presets must be 15, 30, and 60 minutes.');
assert.doesNotMatch(client, /sleepTimerPluginOverlay|sleepTimerPluginDialog/,
    'Sleep Timer must operate inside the native ActionSheet submenu without a separate modal popup.');
assert.doesNotMatch(client, /<h2\b/,
    'The in-place submenu must not render a dialog title header.');
assert.doesNotMatch(client, /<input\b/,
    'Custom duration must use the wheel time picker instead of manual text input.');
assert.match(client, /sleepTimerPluginActionSegment/,
    'The submenu must provide a clear segmented toggle for pause/stop expiry action.');
assert.match(client, /button\.classList\.toggle\('buttonActive', selected\)/,
    'The active expiry action segment must highlight using theme-safe buttonActive styling.');
assert.doesNotMatch(client, /button-submit/,
    'Sleep Timer must not attach button-submit to compact submenu controls where custom themes override it for page submit buttons.');
assert.match(client, /sheet\.style\.animation = 'none';/,
    'Submenu transitions must reset inline style.animation before replaying the entrance animation.');
assert.match(client, /sheet\.style\.animation =\s*'140ms ease-out 0s 1 normal both running sleepTimerPluginSheetIn';/,
    'Submenu transitions must use inline animation so Jellyfin dialogHelper.close() scaledown can replace it cleanly.');
assert.match(client, /sheet\.addEventListener\('closing', onSheetClosing, \{ once: true \}\)/,
    'Submenu must listen for Jellyfin closing events to stop interactions during close animation.');
assert.doesNotMatch(css, /animation\s*:[^;]*!important/,
    'Stylesheet must NEVER use !important on animation, which overrides Jellyfin scaledown and deadlocks backdrop clicks.');
assert.match(css, /\.sleepTimerPluginSubmenu \.actionSheetItemAsideText\s*\{[\s\S]*?margin-inline-start:[^;]+!important;/,
    'Submenu aside text must override Jellyfin 5em margin so the submenu stays compact.');
assert.match(css, /@keyframes sleepTimerPluginSheetIn/,
    'Stylesheet must define the submenu entrance animation keyframes.');
assert.match(css, /\.sleepTimerPluginHiddenItem\s*\{\s*display:\s*none\s*!important;\s*\}/,
    'Hidden native ActionSheet items must use display: none !important so Jellyfin listItem flex rules do not show them.');
assert.match(client, /child\.classList\.add\('sleepTimerPluginHiddenItem'\)/,
    'Opening the submenu must hide native parent items using the !important class.');
assert.match(client, /function createWheelColumn/,
    'Custom duration must provide a scroll-wheel time picker.');
assert.match(client, /addEventListener\('wheel',[\s\S]*?\{ passive: false \}/,
    'Wheel picker must intercept wheel events to advance strictly one step per notch.');
assert.match(client, /addEventListener\('pointerdown'/,
    'Wheel picker must support mouse pointer dragging.');
assert.match(css, /\.sleepTimerPluginWheelCol\s*\{[\s\S]*?scroll-snap-type:\s*y mandatory;/,
    'The wheel picker columns must use vertical scroll snapping.');
assert.match(css, /\.sleepTimerPluginWheelCol\.is-dragging\s*\{[\s\S]*?scroll-snap-type:\s*none;/,
    'Dragging the wheel with a mouse must temporarily disable scroll snap.');
assert.match(css, /\.sleepTimerPluginWheelItem\s*\{[\s\S]*?scroll-snap-align:\s*center;/,
    'Wheel picker items must snap to center.');

const shrunkSheet = {
    style: { left: '100px', top: '400px' },
    getBoundingClientRect: () => ({
        left: 100,
        right: 320,
        top: 400,
        bottom: 580
    })
};
positioningFunctions.adjustSettingsSheetPosition(shrunkSheet, {
    right: 345,
    bottom: 700,
    inlineLeft: '100px',
    inlineTop: '400px'
}, true);
assert.equal(shrunkSheet.style.left, '125px',
    'A narrower submenu must stay right-aligned with the native settings sheet.');
assert.equal(shrunkSheet.style.top, '520px',
    'A shorter submenu must stay bottom-aligned above the gear button.');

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

console.log('Client UI regression checks passed.');
