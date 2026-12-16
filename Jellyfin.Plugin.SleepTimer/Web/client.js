/**
 * Sleep Timer client for Jellyfin Web 10.11.x.
 */
(function () {
    'use strict';

    if (window.__jellyfinSleepTimerLoaded) {
        return;
    }

    window.__jellyfinSleepTimerLoaded = true;

    const clientBuildVersion = '1.3.4.0';

    const copy = {
        zh: {
            title: '定时关闭',
            menuInactive: '未设置',
            menuHint: '暂停播放或退出视频',
            active: '剩余 {time}',
            activeMeta: '时间结束时 · {action}',
            activeTitle: '定时关闭：剩余 {time}',
            statusRunning: '运行中',
            statusPaused: '已暂停',
            pause: '暂停播放',
            stop: '退出视频',
            actionLabel: '时间结束时',
            presets: '选择时长',
            custom: '自定义',
            minutes: '分钟',
            start: '开始计时',
            cancel: '取消定时',
            close: '关闭',
            started: '已设置 {minutes} 分钟后{action}',
            cancelled: '定时关闭已取消',
            invalid: '请输入 1 到 {max} 之间的分钟数',
            error: '操作失败，请检查 Jellyfin 服务器日志',
            minutePreset: '{value} 分钟'
        },
        en: {
            title: 'Sleep Timer',
            menuInactive: 'Not set',
            menuHint: 'Pause playback or exit the video',
            active: '{time} remaining',
            activeMeta: 'When time ends · {action}',
            activeTitle: 'Sleep timer: {time} remaining',
            statusRunning: 'Active',
            statusPaused: 'Paused',
            pause: 'Pause playback',
            stop: 'Exit video',
            actionLabel: 'When time is up',
            presets: 'Choose a duration',
            custom: 'Custom',
            minutes: 'minutes',
            start: 'Start timer',
            cancel: 'Cancel timer',
            close: 'Close',
            started: 'Timer set for {minutes} minutes: {action}',
            cancelled: 'Sleep timer cancelled',
            invalid: 'Enter a value between 1 and {max} minutes',
            error: 'The operation failed. Check the Jellyfin server log.',
            minutePreset: '{value} min'
        }
    };

    const language = String(navigator.language || '').toLowerCase().startsWith('zh')
        ? 'zh'
        : 'en';
    const messages = copy[language];

    const state = {
        options: {
            presetMinutes: [15, 30, 45, 60, 90, 120],
            defaultAction: 'pause',
            maximumMinutes: 720,
            allowCustomDuration: true
        },
        status: { isActive: false },
        selectedAction: 'pause',
        dialog: null,
        busy: false,
        observer: null,
        ensureQueued: false,
        settingsOpenedAt: 0,
        settingsButton: null,
        pendingDialogOpen: false,
        expectedActionSheetCloseUntil: 0
    };

    const actionSheetDismissedMessage = 'ActionSheet closed without resolving';

    function text(key, values) {
        let result = messages[key] || key;
        Object.keys(values || {}).forEach(function (name) {
            result = result.replaceAll('{' + name + '}', String(values[name]));
        });
        return result;
    }

    function clientVersion() {
        return clientBuildVersion;
    }

    function loadStyles() {
        const existing = document.querySelector('#sleepTimerPluginStyles');
        if (existing) {
            return Promise.resolve();
        }

        const version = clientVersion();
        const link = document.createElement('link');
        link.id = 'sleepTimerPluginStyles';
        link.rel = 'stylesheet';
        link.href = window.ApiClient.getUrl(
            'SleepTimer/client.css',
            version ? { v: version } : {});

        return new Promise(function (resolve) {
            link.addEventListener('load', resolve, { once: true });
            link.addEventListener('error', function () {
                console.warn('[Sleep Timer] Client stylesheet could not be loaded.');
                resolve();
            }, { once: true });
            document.head.appendChild(link);
        });
    }

    function apiClientReady() {
        return window.ApiClient &&
            typeof window.ApiClient.getCurrentUserId === 'function' &&
            Boolean(window.ApiClient.getCurrentUserId()) &&
            typeof window.ApiClient.ajax === 'function';
    }

    function waitForApiClient(timeoutMilliseconds) {
        const timeout = timeoutMilliseconds || 60000;
        const startedAt = Date.now();

        return new Promise(function (resolve, reject) {
            const check = function () {
                if (apiClientReady()) {
                    resolve(window.ApiClient);
                    return;
                }

                if (Date.now() - startedAt >= timeout) {
                    reject(new Error('Jellyfin ApiClient was not ready in time.'));
                    return;
                }

                window.setTimeout(check, 300);
            };

            check();
        });
    }

    function deviceId() {
        return typeof window.ApiClient.deviceId === 'function'
            ? window.ApiClient.deviceId()
            : '';
    }

    function apiRequest(path, method, payload, query) {
        const request = {
            type: method || 'GET',
            url: window.ApiClient.getUrl('SleepTimer/' + path, query || {}),
            dataType: 'json'
        };

        if (payload) {
            request.data = JSON.stringify(payload);
            request.contentType = 'application/json';
        }

        return window.ApiClient.ajax(request);
    }

    function normalizeStatus(value) {
        if (!value || !value.isActive) {
            return { isActive: false };
        }

        const rawRemainingSeconds = Number(value.remainingSeconds);
        const fallbackRemainingSeconds = value.endsAtUtc
            ? Math.ceil((Date.parse(value.endsAtUtc) - Date.now()) / 1000)
            : 0;
        const remainingSeconds = Number.isFinite(rawRemainingSeconds)
            ? rawRemainingSeconds
            : Number.isFinite(fallbackRemainingSeconds)
            ? fallbackRemainingSeconds
            : 0;
        return {
            isActive: true,
            timerId: value.timerId || null,
            durationMinutes: Number(value.durationMinutes || 0),
            endsAtUtc: value.endsAtUtc,
            remainingSeconds: Math.max(0, remainingSeconds),
            synchronizedAt: Date.now(),
            isPaused: Boolean(value.isPaused),
            action: value.action === 'stop' ? 'stop' : 'pause'
        };
    }

    function useCurrentPlaybackState(status) {
        if (!status.isActive) {
            return status;
        }

        const video = document.querySelector('video');
        if (video) {
            status.isPaused = video.paused || video.ended;
        }

        return status;
    }

    async function loadOptions() {
        const options = await apiRequest('options');
        if (!options) {
            return;
        }

        const presets = Array.isArray(options.presetMinutes)
            ? options.presetMinutes.map(Number).filter(function (value) {
                return Number.isInteger(value) && value > 0;
            })
            : [];

        state.options = {
            presetMinutes: presets.length ? presets : state.options.presetMinutes,
            defaultAction: options.defaultAction === 'stop' ? 'stop' : 'pause',
            maximumMinutes: Math.max(1, Number(options.maximumMinutes) || 720),
            allowCustomDuration: options.allowCustomDuration !== false
        };
        state.selectedAction = state.options.defaultAction;
    }

    async function loadStatus() {
        if (!apiClientReady()) {
            return;
        }

        const result = await apiRequest('status', 'GET', null, { deviceId: deviceId() });
        state.status = useCurrentPlaybackState(normalizeStatus(result));

        if (state.status.isActive) {
            state.selectedAction = state.status.action;
        }

        renderMenuEntries();
        renderDialogStatus();
    }

    async function startTimer(minutes) {
        const duration = Number(minutes);
        if (!Number.isInteger(duration) ||
            duration < 1 ||
            duration > state.options.maximumMinutes) {
            showToast(text('invalid', { max: state.options.maximumMinutes }), true);
            return;
        }

        if (state.busy) {
            return;
        }

        state.busy = true;
        updateDialogBusyState();

        try {
            const result = await apiRequest('timer', 'POST', {
                durationMinutes: duration,
                action: state.selectedAction,
                deviceId: deviceId()
            });

            state.status = useCurrentPlaybackState(normalizeStatus(result));
            renderMenuEntries();
            closeDialog();
            showToast(text('started', {
                minutes: duration,
                action: actionLabel(state.selectedAction)
            }));
        } catch (error) {
            console.error('[Sleep Timer] Could not start timer:', error);
            showToast(text('error'), true);
        } finally {
            state.busy = false;
            updateDialogBusyState();
        }
    }

    async function cancelTimer() {
        if (state.busy) {
            return;
        }

        state.busy = true;
        updateDialogBusyState();

        try {
            await apiRequest('cancel', 'POST', null, { deviceId: deviceId() });
            state.status = { isActive: false };
            renderMenuEntries();
            closeDialog();
            showToast(text('cancelled'));
        } catch (error) {
            console.error('[Sleep Timer] Could not cancel timer:', error);
            showToast(text('error'), true);
        } finally {
            state.busy = false;
            updateDialogBusyState();
        }
    }

    function remainingSeconds() {
        if (!state.status.isActive) {
            return 0;
        }

        const synchronizedRemaining = Math.max(
            0,
            Number(state.status.remainingSeconds) || 0);
        if (state.status.isPaused) {
            return Math.ceil(synchronizedRemaining);
        }

        const elapsedSeconds = Math.max(
            0,
            (Date.now() - Number(state.status.synchronizedAt || Date.now())) / 1000);
        return Math.max(0, Math.ceil(synchronizedRemaining - elapsedSeconds));
    }

    function formatRemaining(seconds) {
        const safeSeconds = Math.max(0, seconds);
        const hours = Math.floor(safeSeconds / 3600);
        const minutes = Math.floor((safeSeconds % 3600) / 60);
        const secs = safeSeconds % 60;

        if (hours > 0) {
            return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
        }

        return minutes + ':' + String(secs).padStart(2, '0');
    }

    function formatPreset(minutes) {
        return text('minutePreset', { value: minutes });
    }

    function actionLabel(action) {
        return action === 'stop' ? text('stop') : text('pause');
    }

    function isPlayerSettingsSheet(sheet) {
        const ids = new Set(
            Array.from(sheet.querySelectorAll('.actionSheetMenuItem[data-id]'))
                .map(function (item) { return item.getAttribute('data-id'); }));
        const openedFromSettingsButton =
            state.settingsOpenedAt > 0 &&
            Date.now() - state.settingsOpenedAt < 2500;
        const looksLikePlayerSettings =
            ids.has('stats') &&
            ['quality', 'aspectratio', 'playbackrate', 'repeatmode', 'suboffset']
                .some(function (id) { return ids.has(id); });

        return openedFromSettingsButton || looksLikePlayerSettings;
    }

    function compactSettingsSheetRows(sheet) {
        const scroller = sheet.querySelector('.actionSheetScroller');
        if (!scroller) {
            return;
        }

        sheet.classList.remove('sleepTimerPluginSettingsSheetCompact');
        sheet.style.removeProperty('--sleep-timer-settings-row-height');
        if (scroller.scrollHeight <= scroller.clientHeight + 0.5) {
            return;
        }

        const rows = Array.from(scroller.querySelectorAll('.actionSheetMenuItem'));
        if (!rows.length) {
            return;
        }

        const rowsHeight = rows.reduce(function (total, row) {
            return total + row.getBoundingClientRect().height;
        }, 0);
        const nonRowHeight = Math.max(0, scroller.scrollHeight - rowsHeight);
        const availableRowsHeight = Math.max(
            1,
            scroller.clientHeight - nonRowHeight - 1);
        const rowHeight = Math.floor(
            availableRowsHeight / rows.length * 100) / 100;

        sheet.style.setProperty(
            '--sleep-timer-settings-row-height',
            rowHeight + 'px');
        sheet.classList.add('sleepTimerPluginSettingsSheetCompact');
    }

    function adjustSettingsSheetPosition(sheet, previousLayout) {
        if (!actionSheetIsVisible(sheet)) {
            return;
        }

        const viewport = window.visualViewport;
        const viewportLeft = viewport ? viewport.offsetLeft : 0;
        const viewportTop = viewport ? viewport.offsetTop : 0;
        const viewportWidth = viewport ? viewport.width : window.innerWidth;
        const viewportHeight = viewport ? viewport.height : window.innerHeight;
        const edgeGap = 8;
        const minLeft = viewportLeft + edgeGap;
        const minTop = viewportTop + edgeGap;
        const maxRight = viewportLeft + viewportWidth - edgeGap;
        const maxBottom = viewportTop + viewportHeight - edgeGap;
        const rect = sheet.getBoundingClientRect();
        const targetRight = Math.min(previousLayout?.right ?? maxRight, maxRight);
        const targetBottom = Math.min(previousLayout?.bottom ?? maxBottom, maxBottom);

        const inlineLeft = sheet.style.left;
        const left = Number.parseFloat(inlineLeft);
        if (Number.isFinite(left) &&
            (!previousLayout || inlineLeft === previousLayout.inlineLeft)) {
            let delta = Math.min(0, targetRight - rect.right);
            if (rect.left + delta < minLeft) {
                delta += minLeft - (rect.left + delta);
            }
            if (Math.abs(delta) > 0.5) {
                sheet.style.left = (left + delta) + 'px';
            }
        }

        const inlineTop = sheet.style.top;
        const top = Number.parseFloat(inlineTop);
        if (Number.isFinite(top) &&
            (!previousLayout || inlineTop === previousLayout.inlineTop)) {
            let delta = Math.min(0, targetBottom - rect.bottom);
            if (rect.top + delta < minTop) {
                delta += minTop - (rect.top + delta);
            }
            if (Math.abs(delta) > 0.5) {
                sheet.style.top = (top + delta) + 'px';
            }
        }
    }

    function fitSettingsSheetAfterInsertion(sheet, previousLayout) {
        // Jellyfin positions the action sheet before the observer adds our row.
        // Preserve its intended bottom/right edges after the sheet grows.
        compactSettingsSheetRows(sheet);
        adjustSettingsSheetPosition(sheet, previousLayout);
        window.requestAnimationFrame(function () {
            // A custom theme or an orientation change can still alter geometry
            // after insertion; keep the final painted sheet inside the viewport.
            compactSettingsSheetRows(sheet);
            adjustSettingsSheetPosition(sheet, null);
        });
    }

    function createMenuEntry(sheet) {
        const scroller = sheet.querySelector('.actionSheetScroller');
        if (!scroller || sheet.querySelector('.sleepTimerPluginMenuItem')) {
            return false;
        }

        const rectBeforeInsertion = sheet.getBoundingClientRect();
        const previousLayout = {
            right: rectBeforeInsertion.right,
            bottom: rectBeforeInsertion.bottom,
            inlineLeft: sheet.style.left,
            inlineTop: sheet.style.top
        };
        sheet.classList.add('sleepTimerPluginSettingsSheet');

        const button = document.createElement('button');
        button.setAttribute('type', 'button');
        button.setAttribute('aria-haspopup', 'dialog');
        button.className =
            'listItem listItem-button actionSheetMenuItem ' +
            'sleepTimerPluginMenuItem emby-button';
        button.innerHTML = [
            '<div class="listItemBody actionsheetListItemBody">',
            '  <div class="listItemBodyText actionSheetItemText">' + text('title') + '</div>',
            '</div>',
            '<div class="listItemAside actionSheetItemAsideText sleepTimerPluginMenuAside"></div>'
        ].join('');
        button.addEventListener('click', function (event) {
            // Keep Jellyfin's exact row styling, but stop its delegated click
            // handler so an unknown item id is never sent to the player menu.
            event.preventDefault();
            event.stopPropagation();
            openDialogFromSettings(button);
        });

        const qualityItem = scroller.querySelector(
            '.actionSheetMenuItem[data-id="quality"]');
        const statsItem = scroller.querySelector(
            '.actionSheetMenuItem[data-id="stats"]');
        const referenceItem = qualityItem || statsItem ||
            scroller.querySelector('.actionSheetMenuItem');
        ['listItem-border', 'listItem-focusscale', 'actionsheet-xlargeFont']
            .forEach(function (className) {
                if (referenceItem?.classList.contains(className)) {
                    button.classList.add(className);
                }
            });
        if (qualityItem) {
            qualityItem.insertAdjacentElement('afterend', button);
        } else if (statsItem) {
            statsItem.insertAdjacentElement('beforebegin', button);
        } else {
            scroller.appendChild(button);
        }

        fitSettingsSheetAfterInsertion(sheet, previousLayout);

        return true;
    }

    function ensureSettingsMenuEntries() {
        let injectedFromPendingClick = false;
        document.querySelectorAll('.actionSheet').forEach(function (sheet) {
            if (!isPlayerSettingsSheet(sheet)) {
                return;
            }

            if (createMenuEntry(sheet)) {
                injectedFromPendingClick = state.settingsOpenedAt > 0;
            }
        });

        if (injectedFromPendingClick) {
            state.settingsOpenedAt = 0;
        }
        renderMenuEntries();
    }

    function renderMenuEntries() {
        const seconds = remainingSeconds();
        const active = state.status.isActive && seconds > 0;
        const paused = active && Boolean(state.status.isPaused);
        document.querySelectorAll('.sleepTimerPluginMenuItem').forEach(function (button) {
            const aside = button.querySelector('.sleepTimerPluginMenuAside');
            const countdown = active ? formatRemaining(seconds) : text('menuInactive');
            const ariaDetail = active
                ? (paused ? text('statusPaused') + ', ' : '') +
                    text('activeMeta', { action: actionLabel(state.status.action) })
                : text('menuHint');
            const ariaLabel =
                text('title') + ', ' + countdown + ', ' + ariaDetail;

            button.classList.toggle('is-active', active);
            button.classList.toggle('is-paused', paused);
            aside.classList.toggle('buttonActive', active && !paused);
            if (aside.textContent !== countdown) {
                aside.textContent = countdown;
            }
            if (button.getAttribute('aria-label') !== ariaLabel) {
                button.setAttribute('aria-label', ariaLabel);
            }
        });
    }

    function ignoreExpectedActionSheetDismissal(event) {
        const reason = event.reason;
        const message = reason && typeof reason.message === 'string'
            ? reason.message
            : String(reason || '');
        if (Date.now() <= state.expectedActionSheetCloseUntil &&
            message === actionSheetDismissedMessage) {
            state.expectedActionSheetCloseUntil = 0;
            event.preventDefault();
        }
    }

    function actionSheetIsVisible(sheet) {
        if (!sheet || !sheet.isConnected || sheet.classList.contains('hide')) {
            return false;
        }

        const style = window.getComputedStyle(sheet);
        return style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            sheet.getClientRects().length > 0;
    }

    function openDialogFromSettings(button) {
        if (state.pendingDialogOpen) {
            return;
        }

        const sheet = button.closest('.actionSheet');
        const returnFocus = state.settingsButton instanceof HTMLElement &&
            document.contains(state.settingsButton)
            ? state.settingsButton
            : null;
        if (!actionSheetIsVisible(sheet)) {
            showDialog(returnFocus);
            return;
        }

        state.pendingDialogOpen = true;
        state.expectedActionSheetCloseUntil = Date.now() + 4000;
        let completed = false;
        let fallbackTimerId = null;
        let closeCheckFrameId = null;
        const sheetWasInert = sheet.hasAttribute('inert');

        const activeElement = document.activeElement;
        if (sheet.contains(activeElement) && typeof activeElement.blur === 'function') {
            activeElement.blur();
        }
        sheet.setAttribute('inert', '');

        const restoreSheetInteractivity = function () {
            if (!sheetWasInert && sheet.isConnected) {
                sheet.removeAttribute('inert');
            }
        };
        const cleanup = function () {
            if (fallbackTimerId) {
                window.clearTimeout(fallbackTimerId);
                fallbackTimerId = null;
            }
            if (closeCheckFrameId) {
                window.cancelAnimationFrame(closeCheckFrameId);
                closeCheckFrameId = null;
            }
            sheet.removeEventListener('close', openAfterClose);
        };
        const failToOpen = function () {
            if (completed) {
                return;
            }

            completed = true;
            state.pendingDialogOpen = false;
            state.expectedActionSheetCloseUntil = 0;
            cleanup();
            restoreSheetInteractivity();
            console.warn('[Sleep Timer] Player settings menu did not close in time.');
            showToast(text('error'), true);
        };
        const revealDialog = function () {
            if (completed || actionSheetIsVisible(sheet)) {
                return;
            }

            completed = true;
            state.pendingDialogOpen = false;
            cleanup();
            restoreSheetInteractivity();
            window.requestAnimationFrame(function () {
                const hasOpenSheet = Array.from(document.querySelectorAll('.actionSheet'))
                    .some(actionSheetIsVisible);
                if (hasOpenSheet) {
                    state.expectedActionSheetCloseUntil = 0;
                    console.warn('[Sleep Timer] Another action sheet is still open.');
                    showToast(text('error'), true);
                    return;
                }

                showDialog(returnFocus);
            });
        };
        const openAfterClose = function () {
            revealDialog();
        };
        const checkForClose = function () {
            if (completed) {
                return;
            }
            if (!actionSheetIsVisible(sheet)) {
                revealDialog();
                return;
            }

            closeCheckFrameId = window.requestAnimationFrame(checkForClose);
        };

        sheet.addEventListener('close', openAfterClose, { once: true });
        fallbackTimerId = window.setTimeout(failToOpen, 1800);
        closeCheckFrameId = window.requestAnimationFrame(checkForClose);
        try {
            window.history.back();
        } catch (error) {
            console.warn('[Sleep Timer] Could not close player settings:', error);
            failToOpen();
        }
    }

    function markPlayerSettingsOpen(event) {
        const target = event.target instanceof Element
            ? event.target.closest('.btnVideoOsdSettings')
            : null;
        if (!target) {
            return;
        }

        state.settingsOpenedAt = Date.now();
        state.settingsButton = target;
        window.setTimeout(scheduleEnsureSettingsMenuEntries, 0);
        window.setTimeout(scheduleEnsureSettingsMenuEntries, 120);
    }

    function showDialog(returnFocus) {
        closeDialog();

        const previousFocus = returnFocus instanceof HTMLElement
            ? returnFocus
            : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const overlay = document.createElement('div');
        overlay.className = 'sleepTimerPluginOverlay';
        overlay.innerHTML = [
            '<section class="sleepTimerPluginDialog dialog" role="dialog" aria-modal="true" aria-labelledby="sleepTimerPluginTitle" tabindex="-1">',
            '  <header class="sleepTimerPluginHeader">',
            '    <div class="sleepTimerPluginTitleGroup">',
            '      <span class="material-icons sleepTimerPluginTitleIcon" aria-hidden="true">timer</span>',
            '      <h2 id="sleepTimerPluginTitle">' + text('title') + '</h2>',
            '    </div>',
            '    <button type="button" class="sleepTimerPluginClose paper-icon-button-light" aria-label="' + text('close') + '">',
            '      <span class="material-icons" aria-hidden="true">close</span>',
            '    </button>',
            '  </header>',
            '  <div class="sleepTimerPluginStatus" aria-live="polite" hidden>',
            '    <div class="sleepTimerPluginStatusRow">',
            '      <div class="sleepTimerPluginStatusTime"></div>',
            '      <span class="sleepTimerPluginStatusBadge">',
            '        <span class="sleepTimerPluginStatusDot" aria-hidden="true"></span>',
            '        <span class="sleepTimerPluginStatusBadgeText"></span>',
            '      </span>',
            '    </div>',
            '    <div class="sleepTimerPluginStatusMeta secondaryText"></div>',
            '  </div>',
            '  <div class="sleepTimerPluginSection">',
            '    <div class="sleepTimerPluginLabel">' + text('actionLabel') + '</div>',
            '    <div class="sleepTimerPluginActions" role="group" aria-label="' + text('actionLabel') + '">',
            '      <button type="button" class="sleepTimerPluginChoice emby-button raised" data-action="pause"><span class="material-icons" aria-hidden="true">pause</span><span>' + text('pause') + '</span></button>',
            '      <button type="button" class="sleepTimerPluginChoice emby-button raised" data-action="stop"><span class="material-icons" aria-hidden="true">stop</span><span>' + text('stop') + '</span></button>',
            '    </div>',
            '  </div>',
            '  <div class="sleepTimerPluginSection">',
            '    <div class="sleepTimerPluginLabel">' + text('presets') + '</div>',
            '    <div class="sleepTimerPluginPresets"></div>',
            '  </div>',
            '  <div class="sleepTimerPluginCustom"></div>',
            '  <button type="button" class="sleepTimerPluginCancel emby-button button-flat secondaryText">' + text('cancel') + '</button>',
            '</section>'
        ].join('');

        document.body.appendChild(overlay);

        const closeButton = overlay.querySelector('.sleepTimerPluginClose');
        closeButton.addEventListener('click', closeDialog);
        overlay.addEventListener('click', function (event) {
            if (event.target === overlay) {
                closeDialog();
            }
        });

        const actionButtons = Array.from(overlay.querySelectorAll('[data-action]'));
        actionButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                state.selectedAction = button.dataset.action === 'stop' ? 'stop' : 'pause';
                renderActionButtons();
            });
        });

        const presetsContainer = overlay.querySelector('.sleepTimerPluginPresets');
        state.options.presetMinutes.forEach(function (minutes) {
            const preset = document.createElement('button');
            preset.type = 'button';
            preset.className = 'sleepTimerPluginPreset emby-button raised';
            preset.textContent = formatPreset(minutes);
            preset.addEventListener('click', function () {
                startTimer(minutes);
            });
            presetsContainer.appendChild(preset);
        });

        const customContainer = overlay.querySelector('.sleepTimerPluginCustom');
        if (state.options.allowCustomDuration) {
            const maximumLength = String(state.options.maximumMinutes).length;
            const initialMinutes = Math.min(30, state.options.maximumMinutes);
            customContainer.innerHTML = [
                '<label class="sleepTimerPluginLabel" id="sleepTimerPluginCustomLabel" for="sleepTimerPluginMinutes">' + text('custom') + '</label>',
                '<div class="sleepTimerPluginCustomRow">',
                '  <div class="sleepTimerPluginInputShell">',
                '    <input id="sleepTimerPluginMinutes" class="sleepTimerPluginMinutes emby-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="' + maximumLength + '" value="' + initialMinutes + '" autocomplete="off" autocapitalize="off" enterkeyhint="done" spellcheck="false" aria-describedby="sleepTimerPluginMinutesUnit">',
                '    <span id="sleepTimerPluginMinutesUnit" class="sleepTimerPluginInputSuffix secondaryText">' + text('minutes') + '</span>',
                '  </div>',
                '  <button type="button" class="sleepTimerPluginStart emby-button raised button-submit">' + text('start') + '</button>',
                '</div>',
            ].join('');

            customContainer.querySelector('.sleepTimerPluginStart').addEventListener('click', function () {
                startTimer(Number(customContainer.querySelector('.sleepTimerPluginMinutes').value));
            });
            const minutesInput = customContainer.querySelector('.sleepTimerPluginMinutes');
            minutesInput.addEventListener('input', function (event) {
                if (event.isComposing) {
                    return;
                }

                const digits = event.target.value.replace(/\D/g, '').slice(0, maximumLength);
                if (event.target.value !== digits) {
                    event.target.value = digits;
                }
            });
            minutesInput.addEventListener('keydown', function (event) {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    startTimer(Number(event.target.value));
                }
            });
        }

        const dialog = overlay.querySelector('.sleepTimerPluginDialog');
        overlay.querySelector('.sleepTimerPluginCancel').addEventListener('click', cancelTimer);

        const keyHandler = function (event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeDialog();
                return;
            }

            if (event.key !== 'Tab') {
                return;
            }

            const focusable = Array.from(
                overlay.querySelectorAll('button:not(:disabled):not([hidden]), input:not(:disabled)'))
                .filter(function (element) {
                    return element.getClientRects().length > 0;
                });
            if (!focusable.length) {
                return;
            }

            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey &&
                (document.activeElement === first || document.activeElement === dialog)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        const focusInHandler = function (event) {
            if (state.dialog?.overlay === overlay && !overlay.contains(event.target)) {
                event.stopPropagation();
                dialog.focus({ preventScroll: true });
            }
        };
        document.addEventListener('keydown', keyHandler);
        document.addEventListener('focusin', focusInHandler, true);
        state.dialog = {
            overlay: overlay,
            keyHandler: keyHandler,
            focusInHandler: focusInHandler,
            previousFocus: previousFocus
        };

        renderActionButtons();
        renderDialogStatus();
        updateDialogBusyState();
        dialog.focus({ preventScroll: true });

        loadStatus().catch(function (error) {
            console.warn('[Sleep Timer] Could not refresh status for dialog:', error);
        });
    }

    function closeDialog() {
        if (!state.dialog) {
            return;
        }

        const previousFocus = state.dialog.previousFocus;
        document.removeEventListener('keydown', state.dialog.keyHandler);
        document.removeEventListener('focusin', state.dialog.focusInHandler, true);
        state.dialog.overlay.remove();
        state.dialog = null;
        if (previousFocus && document.contains(previousFocus)) {
            previousFocus.focus({ preventScroll: true });
        }
    }

    function renderActionButtons() {
        if (!state.dialog) {
            return;
        }

        state.dialog.overlay.querySelectorAll('[data-action]').forEach(function (button) {
            const selected = button.dataset.action === state.selectedAction;
            button.classList.toggle('is-selected', selected);
            button.classList.toggle('button-submit', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
    }

    function renderDialogStatus() {
        if (!state.dialog) {
            return;
        }

        const status = state.dialog.overlay.querySelector('.sleepTimerPluginStatus');
        const statusTime = status.querySelector('.sleepTimerPluginStatusTime');
        const statusBadge = status.querySelector('.sleepTimerPluginStatusBadge');
        const statusBadgeText = status.querySelector('.sleepTimerPluginStatusBadgeText');
        const statusMeta = status.querySelector('.sleepTimerPluginStatusMeta');
        const cancel = state.dialog.overlay.querySelector('.sleepTimerPluginCancel');
        if (state.status.isActive) {
            const paused = Boolean(state.status.isPaused);
            status.hidden = false;
            status.classList.add('is-active');
            status.classList.toggle('is-paused', paused);
            statusTime.classList.toggle('buttonActive', !paused);
            statusTime.textContent = text('active', {
                time: formatRemaining(remainingSeconds())
            });
            statusBadge.classList.toggle('is-paused', paused);
            statusBadge.classList.toggle('buttonActive', !paused);
            statusBadgeText.textContent = paused
                ? text('statusPaused')
                : text('statusRunning');
            statusMeta.hidden = false;
            statusMeta.textContent = text('activeMeta', {
                action: actionLabel(state.status.action)
            });
            cancel.hidden = false;
        } else {
            status.hidden = true;
            status.classList.remove('is-active', 'is-paused');
            statusTime.classList.remove('buttonActive');
            statusTime.textContent = '';
            statusBadge.classList.remove('is-paused', 'buttonActive');
            statusBadgeText.textContent = '';
            statusMeta.hidden = true;
            statusMeta.textContent = '';
            cancel.hidden = true;
        }
    }

    function updateDialogBusyState() {
        if (!state.dialog) {
            return;
        }

        state.dialog.overlay.querySelectorAll('button, input').forEach(function (element) {
            element.disabled = state.busy;
        });
    }

    function handlePlaybackStateChange(event) {
        const video = event.target instanceof HTMLMediaElement
            ? event.target
            : null;
        if (!video || video.tagName !== 'VIDEO' || !state.status.isActive) {
            return;
        }

        state.status.remainingSeconds = remainingSeconds();
        state.status.synchronizedAt = Date.now();
        state.status.isPaused = video.paused || video.ended;
        renderMenuEntries();
        renderDialogStatus();
    }

    function tick() {
        renderMenuEntries();
        if (state.status.isActive) {
            renderDialogStatus();
        }
    }

    function showToast(message, isError) {
        const existing = document.querySelector('.sleepTimerPluginToast');
        if (existing) {
            existing.remove();
        }

        const toast = document.createElement('div');
        toast.className = 'sleepTimerPluginToast toast' + (isError ? ' button-delete' : '');
        toast.setAttribute('role', 'status');
        toast.textContent = message;
        document.body.appendChild(toast);
        window.requestAnimationFrame(function () {
            toast.classList.add('is-visible');
        });
        window.setTimeout(function () {
            toast.classList.remove('is-visible');
            window.setTimeout(function () { toast.remove(); }, 220);
        }, 3200);
    }

    function scheduleEnsureSettingsMenuEntries() {
        if (state.ensureQueued) {
            return;
        }

        state.ensureQueued = true;
        window.requestAnimationFrame(function () {
            state.ensureQueued = false;
            ensureSettingsMenuEntries();
        });
    }

    async function initialize() {
        try {
            await waitForApiClient();
            await loadStyles();
            await Promise.allSettled([loadOptions(), loadStatus()]);
            ensureSettingsMenuEntries();

            state.observer = new MutationObserver(scheduleEnsureSettingsMenuEntries);
            state.observer.observe(document.body, { childList: true, subtree: true });
            document.addEventListener('click', markPlayerSettingsOpen, true);
            document.addEventListener('play', handlePlaybackStateChange, true);
            document.addEventListener('pause', handlePlaybackStateChange, true);
            document.addEventListener('ended', handlePlaybackStateChange, true);
            window.addEventListener('unhandledrejection', ignoreExpectedActionSheetDismissal);
            window.addEventListener('hashchange', scheduleEnsureSettingsMenuEntries);
            window.setInterval(tick, 1000);
            window.setInterval(function () {
                loadStatus().catch(function (error) {
                    console.debug('[Sleep Timer] Status refresh failed:', error);
                });
            }, 5000);

            window.JellyfinSleepTimer = {
                version: clientVersion(),
                open: showDialog,
                refresh: loadStatus,
                cancel: cancelTimer,
                diagnostics: function () {
                    return {
                        version: clientVersion(),
                        apiReady: apiClientReady(),
                        menuEntries: document.querySelectorAll(
                            '.sleepTimerPluginMenuItem').length,
                        status: state.status
                    };
                }
            };
            console.info(
                '[Sleep Timer] Client initialized. Open the player settings menu to use it.');
        } catch (error) {
            console.error('[Sleep Timer] Client initialization failed:', error);
        }
    }

    initialize();
}());
