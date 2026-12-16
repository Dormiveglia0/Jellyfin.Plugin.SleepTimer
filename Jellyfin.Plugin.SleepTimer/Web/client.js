/**
 * Sleep Timer client for Jellyfin Web 10.11.x.
 */
(function () {
    'use strict';

    if (window.__jellyfinSleepTimerLoaded) {
        return;
    }

    window.__jellyfinSleepTimerLoaded = true;

    const clientBuildVersion = '1.3.9.0';

    const copy = {
        zh: {
            title: '定时关闭',
            menuInactive: '未设置',
            menuHint: '暂停播放或退出视频',
            activeMeta: '时间结束时 · {action}',
            statusPaused: '已暂停',
            pause: '暂停播放',
            stop: '退出视频',
            actionLabel: '到时操作',
            custom: '自定义',
            back: '返回',
            confirm: '确定',
            cancel: '关闭定时',
            hoursUnit: '小时',
            minutesUnit: '分钟',
            hoursLabel: '小时',
            minutesLabel: '分钟',
            started: '已设置 {minutes} 分钟后{action}',
            cancelled: '定时关闭已取消',
            invalid: '请选择 1 到 {max} 分钟之间的时长',
            error: '操作失败，请检查 Jellyfin 服务器日志',
            minutePreset: '{value} 分钟'
        },
        en: {
            title: 'Sleep Timer',
            menuInactive: 'Not set',
            menuHint: 'Pause playback or exit the video',
            activeMeta: 'When time ends · {action}',
            statusPaused: 'Paused',
            pause: 'Pause playback',
            stop: 'Exit video',
            actionLabel: 'When time ends',
            custom: 'Custom',
            back: 'Back',
            confirm: 'Confirm',
            cancel: 'Turn off timer',
            hoursUnit: 'hr',
            minutesUnit: 'min',
            hoursLabel: 'Hours',
            minutesLabel: 'Minutes',
            started: 'Timer set for {minutes} minutes: {action}',
            cancelled: 'Sleep timer cancelled',
            invalid: 'Choose a duration between 1 and {max} minutes',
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
            presetMinutes: [15, 30, 60],
            defaultAction: 'pause',
            maximumMinutes: 720,
            allowCustomDuration: true
        },
        status: { isActive: false },
        selectedAction: 'pause',
        submenu: null,
        busy: false,
        observer: null,
        ensureQueued: false,
        settingsOpenedAt: 0,
        settingsButton: null,
        expectedActionSheetCloseUntil: 0
    };

    const actionSheetDismissedMessage = 'ActionSheet closed without resolving';
    const wheelItemHeight = 34;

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
        renderSubmenuStatus();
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
        updateSubmenuBusyState();

        try {
            const action = state.selectedAction === 'stop' ? 'stop' : 'pause';
            const result = await apiRequest('timer', 'POST', {
                durationMinutes: duration,
                action: action,
                deviceId: deviceId()
            });

            state.status = useCurrentPlaybackState(normalizeStatus(result));
            renderMenuEntries();
            closeActiveActionSheet();
            showToast(text('started', {
                minutes: duration,
                action: actionLabel(action)
            }));
        } catch (error) {
            console.error('[Sleep Timer] Could not start timer:', error);
            showToast(text('error'), true);
        } finally {
            state.busy = false;
            updateSubmenuBusyState();
        }
    }

    async function cancelTimer() {
        if (state.busy) {
            return;
        }

        state.busy = true;
        updateSubmenuBusyState();

        try {
            await apiRequest('cancel', 'POST', null, { deviceId: deviceId() });
            state.status = { isActive: false };
            renderMenuEntries();
            closeActiveActionSheet();
            showToast(text('cancelled'));
        } catch (error) {
            console.error('[Sleep Timer] Could not cancel timer:', error);
            showToast(text('error'), true);
        } finally {
            state.busy = false;
            updateSubmenuBusyState();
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
        if (sheet.classList.contains('sleepTimerPluginSubmenuActive')) {
            return;
        }
        if (scroller.scrollHeight <= scroller.clientHeight + 0.5) {
            return;
        }

        const rows = Array.from(scroller.querySelectorAll('.actionSheetMenuItem'))
            .filter(function (row) {
                return !row.hidden && !row.classList?.contains('sleepTimerPluginHiddenItem');
            });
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

    function adjustSettingsSheetPosition(sheet, previousLayout, anchorEdges) {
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
            (anchorEdges || !previousLayout || inlineLeft === previousLayout.inlineLeft)) {
            let delta = anchorEdges
                ? targetRight - rect.right
                : Math.min(0, targetRight - rect.right);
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
            (anchorEdges || !previousLayout || inlineTop === previousLayout.inlineTop)) {
            let delta = anchorEdges
                ? targetBottom - rect.bottom
                : Math.min(0, targetBottom - rect.bottom);
            if (rect.top + delta < minTop) {
                delta += minTop - (rect.top + delta);
            }
            if (Math.abs(delta) > 0.5) {
                sheet.style.top = (top + delta) + 'px';
            }
        }
    }

    function fitSettingsSheetAfterInsertion(sheet, previousLayout, anchorEdges) {
        // Jellyfin positions the action sheet before the observer adds our row.
        // Preserve its intended bottom/right edges after the sheet changes size.
        compactSettingsSheetRows(sheet);
        adjustSettingsSheetPosition(sheet, previousLayout, Boolean(anchorEdges));
        window.requestAnimationFrame(function () {
            // A custom theme or an orientation change can still alter geometry
            // after insertion; keep the final painted sheet inside the viewport.
            compactSettingsSheetRows(sheet);
            adjustSettingsSheetPosition(
                sheet,
                anchorEdges ? previousLayout : null,
                Boolean(anchorEdges));
        });
    }

    function createNativeRowButton(label, asideText, inheritedClasses, onClick) {
        const button = document.createElement('button');
        button.setAttribute('type', 'button');
        button.className =
            'listItem listItem-button actionSheetMenuItem ' +
            'sleepTimerPluginSubmenuItem emby-button';
        (inheritedClasses || []).forEach(function (className) {
            button.classList.add(className);
        });
        button.innerHTML = [
            '<div class="listItemBody actionsheetListItemBody">',
            '  <div class="listItemBodyText actionSheetItemText"></div>',
            '</div>',
            '<div class="listItemAside actionSheetItemAsideText sleepTimerPluginMenuAside"></div>'
        ].join('');
        button.querySelector('.actionSheetItemText').textContent = label;
        const aside = button.querySelector('.sleepTimerPluginMenuAside');
        aside.textContent = asideText || '';
        aside.hidden = !asideText;
        button.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (!state.busy && !state.submenu?.closing && typeof onClick === 'function') {
                onClick(event);
            }
        });
        return button;
    }

    function createMenuEntry(sheet) {
        const scroller = sheet.querySelector('.actionSheetScroller');
        if (!scroller ||
            sheet.querySelector('.sleepTimerPluginMenuItem') ||
            sheet.querySelector('.sleepTimerPluginSubmenu')) {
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
        button.setAttribute('aria-haspopup', 'menu');
        button.className =
            'listItem listItem-button actionSheetMenuItem ' +
            'sleepTimerPluginMenuItem emby-button';
        button.innerHTML = [
            '<div class="listItemBody actionsheetListItemBody">',
            '  <div class="listItemBodyText actionSheetItemText">' + text('title') + '</div>',
            '</div>',
            '<div class="listItemAside actionSheetItemAsideText sleepTimerPluginMenuAside"></div>'
        ].join('');

        const qualityItem = scroller.querySelector(
            '.actionSheetMenuItem[data-id="quality"]');
        const statsItem = scroller.querySelector(
            '.actionSheetMenuItem[data-id="stats"]');
        const referenceItem = qualityItem || statsItem ||
            scroller.querySelector('.actionSheetMenuItem');
        const inheritedClasses = ['listItem-border', 'listItem-focusscale', 'actionsheet-xlargeFont']
            .filter(function (className) {
                return Boolean(referenceItem?.classList.contains(className));
            });
        inheritedClasses.forEach(function (className) {
            button.classList.add(className);
        });

        button.addEventListener('click', function (event) {
            // Keep Jellyfin's exact row styling, but stop its delegated click
            // handler so an unknown item id is never sent to the player menu.
            event.preventDefault();
            event.stopPropagation();
            openSubmenuInSheet(sheet, inheritedClasses);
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

    function cleanupSubmenuState() {
        if (!state.submenu) {
            return;
        }

        const current = state.submenu;
        state.submenu = null;
        if (current.sheet && current.onSheetClosing) {
            current.sheet.removeEventListener('closing', current.onSheetClosing);
        }
        if (current.sheet && current.onSheetClose) {
            current.sheet.removeEventListener('close', current.onSheetClose);
        }
        if (current.sheet && current.sheet.isConnected) {
            current.sheet.classList.remove('sleepTimerPluginSubmenuActive');
        }
        if (current.container && current.container.isConnected) {
            current.container.remove();
        }
        (current.hiddenItems || []).forEach(function (item) {
            if (item && item.isConnected) {
                item.classList.remove('sleepTimerPluginHiddenItem');
                item.hidden = false;
            }
        });
    }

    function closeActiveActionSheet() {
        const sheet = state.submenu?.sheet ||
            Array.from(document.querySelectorAll('.actionSheet')).find(actionSheetIsVisible);
        if (!actionSheetIsVisible(sheet)) {
            cleanupSubmenuState();
            return;
        }

        if (state.submenu) {
            state.submenu.closing = true;
        }
        state.expectedActionSheetCloseUntil = Date.now() + 4000;
        try {
            window.history.back();
        } catch (error) {
            console.warn('[Sleep Timer] Could not close player settings:', error);
            cleanupSubmenuState();
        }
    }

    function createWheelColumn(count, unit, ariaLabel, getValue, setValue) {
        const column = document.createElement('div');
        column.className = 'sleepTimerPluginWheelCol';
        column.setAttribute('role', 'listbox');
        column.setAttribute('aria-label', ariaLabel);
        column.setAttribute('tabindex', '0');

        const topSpacer = document.createElement('div');
        topSpacer.className = 'sleepTimerPluginWheelSpacer';
        column.appendChild(topSpacer);

        const items = [];
        let suppressNextClick = false;
        let programmaticTarget = null;
        let programmaticTimerId = null;

        function syncSelection() {
            const selected = getValue();
            items.forEach(function (item, index) {
                const isSelected = index === selected;
                item.classList.toggle('is-selected', isSelected);
                item.setAttribute('aria-selected', String(isSelected));
            });
        }

        function scrollToIndex(index, smooth) {
            const clamped = Math.max(0, Math.min(count - 1, index));
            setValue(clamped);
            syncSelection();
            if (programmaticTimerId) {
                window.clearTimeout(programmaticTimerId);
                programmaticTimerId = null;
            }
            if (smooth) {
                programmaticTarget = clamped;
                column.scrollTo({ top: clamped * wheelItemHeight, behavior: 'smooth' });
                programmaticTimerId = window.setTimeout(function () {
                    programmaticTarget = null;
                    programmaticTimerId = null;
                }, 260);
            } else {
                programmaticTarget = null;
                column.scrollTop = clamped * wheelItemHeight;
            }
        }

        for (let index = 0; index < count; index += 1) {
            const item = document.createElement('div');
            item.className = 'sleepTimerPluginWheelItem';
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', 'false');
            item.dataset.value = String(index);
            item.textContent = index + ' ' + unit;
            item.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                if (suppressNextClick) {
                    suppressNextClick = false;
                    return;
                }
                scrollToIndex(index, true);
            });
            column.appendChild(item);
            items.push(item);
        }

        const bottomSpacer = document.createElement('div');
        bottomSpacer.className = 'sleepTimerPluginWheelSpacer';
        column.appendChild(bottomSpacer);

        // Mouse wheel: strictly 1 item per notch (or accumulated trackpad step).
        let wheelAccum = 0;
        let wheelLockUntil = 0;
        column.addEventListener('wheel', function (event) {
            if (!event.deltaY) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();

            const now = Date.now();
            const isDiscreteNotch = event.deltaMode !== 0 || Math.abs(event.deltaY) >= 40;
            if (isDiscreteNotch) {
                wheelAccum = 0;
                if (now < wheelLockUntil) {
                    return;
                }
                wheelLockUntil = now + 45;
                scrollToIndex(getValue() + Math.sign(event.deltaY), true);
                return;
            }

            wheelAccum += event.deltaY;
            if (Math.abs(wheelAccum) >= 28) {
                const direction = Math.sign(wheelAccum);
                wheelAccum = 0;
                scrollToIndex(getValue() + direction, true);
            }
        }, { passive: false });

        // Mouse drag support (touch scrolls natively).
        let dragPointerId = null;
        let dragStartY = 0;
        let dragStartScrollTop = 0;
        let dragMoved = false;

        function endPointerDrag(event) {
            if (dragPointerId === null || event.pointerId !== dragPointerId) {
                return;
            }
            dragPointerId = null;
            column.classList.remove('is-dragging');
            try {
                column.releasePointerCapture(event.pointerId);
            } catch {
                // Pointer capture may already be released.
            }
            if (dragMoved) {
                suppressNextClick = true;
                window.setTimeout(function () { suppressNextClick = false; }, 0);
                const nearest = Math.round(column.scrollTop / wheelItemHeight);
                scrollToIndex(nearest, true);
            }
            dragMoved = false;
        }

        column.addEventListener('pointerdown', function (event) {
            if (event.pointerType === 'touch' || event.button !== 0) {
                return;
            }
            dragPointerId = event.pointerId;
            dragStartY = event.clientY;
            dragStartScrollTop = column.scrollTop;
            dragMoved = false;
            programmaticTarget = null;
            column.classList.add('is-dragging');
            try {
                column.setPointerCapture(event.pointerId);
            } catch {
                // Ignore capture failures on synthetic events.
            }
        });

        column.addEventListener('pointermove', function (event) {
            if (dragPointerId === null || event.pointerId !== dragPointerId) {
                return;
            }
            const deltaY = event.clientY - dragStartY;
            if (!dragMoved && Math.abs(deltaY) >= 4) {
                dragMoved = true;
            }
            if (!dragMoved) {
                return;
            }
            event.preventDefault();
            const maxScroll = (count - 1) * wheelItemHeight;
            const nextTop = Math.max(0, Math.min(maxScroll, dragStartScrollTop - deltaY));
            column.scrollTop = nextTop;
            const nearest = Math.max(0, Math.min(count - 1, Math.round(nextTop / wheelItemHeight)));
            if (nearest !== getValue()) {
                setValue(nearest);
                syncSelection();
            }
        });

        column.addEventListener('pointerup', endPointerDrag);
        column.addEventListener('pointercancel', endPointerDrag);

        // Touch / native scroll snapping sync.
        let snapTimerId = null;
        column.addEventListener('scroll', function () {
            if (dragPointerId !== null || programmaticTarget !== null) {
                return;
            }
            if (snapTimerId) {
                window.clearTimeout(snapTimerId);
            }
            const index = Math.max(
                0,
                Math.min(count - 1, Math.round(column.scrollTop / wheelItemHeight)));
            setValue(index);
            syncSelection();
            snapTimerId = window.setTimeout(function () {
                scrollToIndex(index, true);
            }, 90);
        }, { passive: true });

        column.addEventListener('keydown', function (event) {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            scrollToIndex(getValue() + delta, true);
        });

        return {
            element: column,
            jumpTo: function (value) {
                scrollToIndex(value, false);
            }
        };
    }

    function openSubmenuInSheet(sheet, inheritedClasses) {
        const scroller = sheet?.querySelector('.actionSheetScroller');
        if (!scroller) {
            return;
        }

        cleanupSubmenuState();

        const rectBeforeSwitch = sheet.getBoundingClientRect();
        const anchorLayout = {
            right: rectBeforeSwitch.right,
            bottom: rectBeforeSwitch.bottom,
            inlineLeft: sheet.style.left,
            inlineTop: sheet.style.top
        };

        const hiddenItems = [];
        Array.from(scroller.children).forEach(function (child) {
            if (!child.classList.contains('sleepTimerPluginHiddenItem')) {
                child.classList.add('sleepTimerPluginHiddenItem');
                child.hidden = true;
                hiddenItems.push(child);
            }
        });
        const sheetTitle = sheet.querySelector('.actionSheetTitle');
        if (sheetTitle && !sheetTitle.classList.contains('sleepTimerPluginHiddenItem')) {
            sheetTitle.classList.add('sleepTimerPluginHiddenItem');
            sheetTitle.hidden = true;
            hiddenItems.push(sheetTitle);
        }

        sheet.classList.add('sleepTimerPluginSubmenuActive');

        const container = document.createElement('div');
        container.className = 'sleepTimerPluginSubmenu';
        container.addEventListener('click', function (event) {
            event.stopPropagation();
        });

        // View 1: Native-style Sleep Timer submenu (no title, presets + Custom)
        const menuView = document.createElement('div');
        menuView.className = 'sleepTimerPluginSubmenuView';

        const cancelWrap = document.createElement('div');
        cancelWrap.className = 'sleepTimerPluginCancelWrap';
        cancelWrap.hidden = true;
        const cancelRow = createNativeRowButton(
            text('cancel'),
            '',
            inheritedClasses,
            cancelTimer);
        cancelRow.classList.add('sleepTimerPluginCancelRow');
        cancelRow.querySelector('.actionSheetItemText').classList.add('buttonActive');
        cancelWrap.appendChild(cancelRow);
        menuView.appendChild(cancelWrap);

        state.options.presetMinutes.forEach(function (minutes) {
            const presetRow = createNativeRowButton(
                formatPreset(minutes),
                '',
                inheritedClasses,
                function () {
                    startTimer(minutes);
                });
            presetRow.classList.add('sleepTimerPluginPresetRow');
            menuView.appendChild(presetRow);
        });

        let pickerView = null;
        let hourControl = null;
        let minuteControl = null;
        const initialTotal = Math.min(45, state.options.maximumMinutes);
        let selectedHours = Math.floor(initialTotal / 60);
        let selectedMinutes = initialTotal % 60;

        function triggerSubmenuAnimation() {
            const prefersReducedMotion =
                typeof window.matchMedia === 'function' &&
                window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            if (prefersReducedMotion) {
                sheet.style.removeProperty('animation');
                return;
            }

            // Use inline animation without !important so Jellyfin's dialogHelper.close()
            // can cleanly replace it with `scaledown` and receive `animationend`.
            sheet.style.animation = 'none';
            void sheet.offsetWidth;
            sheet.style.animation =
                '140ms ease-out 0s 1 normal both running sleepTimerPluginSheetIn';
        }

        function switchSubmenuView(mode) {
            if (state.submenu?.closing) {
                return;
            }

            sheet.style.animation = 'none';
            menuView.hidden = mode !== 'menu';
            if (pickerView) {
                pickerView.hidden = mode !== 'picker';
            }
            if (mode === 'picker') {
                if (hourControl) {
                    hourControl.jumpTo(selectedHours);
                }
                if (minuteControl) {
                    minuteControl.jumpTo(selectedMinutes);
                }
            }
            compactSettingsSheetRows(sheet);
            adjustSettingsSheetPosition(sheet, anchorLayout, true);
            triggerSubmenuAnimation();
        }

        if (state.options.allowCustomDuration) {
            const customRow = createNativeRowButton(
                text('custom'),
                '\u203A',
                inheritedClasses,
                function () {
                    switchSubmenuView('picker');
                });
            customRow.classList.add('sleepTimerPluginCustomTrigger');
            menuView.appendChild(customRow);

            // View 2: Custom wheel time picker (in-place, no manual typing)
            pickerView = document.createElement('div');
            pickerView.className = 'sleepTimerPluginPickerView';
            pickerView.hidden = true;

            const maxMinutes = state.options.maximumMinutes;
            const maxHours = Math.floor(maxMinutes / 60);
            const minuteCount = maxHours > 0 ? 60 : Math.min(60, maxMinutes + 1);

            const wheelWrap = document.createElement('div');
            wheelWrap.className = 'sleepTimerPluginWheelWrap';
            if (maxHours === 0) {
                wheelWrap.classList.add('is-minutes-only');
            }

            const band = document.createElement('div');
            band.className = 'sleepTimerPluginWheelBand';
            band.setAttribute('aria-hidden', 'true');
            wheelWrap.appendChild(band);

            if (maxHours > 0) {
                hourControl = createWheelColumn(
                    maxHours + 1,
                    text('hoursUnit'),
                    text('hoursLabel'),
                    function () { return selectedHours; },
                    function (value) { selectedHours = value; });
                wheelWrap.appendChild(hourControl.element);
            }

            minuteControl = createWheelColumn(
                minuteCount,
                text('minutesUnit'),
                text('minutesLabel'),
                function () { return selectedMinutes; },
                function (value) { selectedMinutes = value; });
            wheelWrap.appendChild(minuteControl.element);
            pickerView.appendChild(wheelWrap);

            const pickerDivider = document.createElement('div');
            pickerDivider.className = 'sleepTimerPluginSubmenuDivider';
            pickerView.appendChild(pickerDivider);

            const pickerActions = document.createElement('div');
            pickerActions.className = 'sleepTimerPluginPickerActions';

            const backButton = document.createElement('button');
            backButton.type = 'button';
            backButton.className = 'sleepTimerPluginPickerBtn emby-button secondaryText';
            backButton.textContent = text('back');
            backButton.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                switchSubmenuView('menu');
            });

            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.className = 'sleepTimerPluginPickerBtn sleepTimerPluginPickerConfirm emby-button buttonActive';
            confirmButton.textContent = text('confirm');
            confirmButton.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                if (state.submenu?.closing) {
                    return;
                }
                const totalMinutes = selectedHours * 60 + selectedMinutes;
                startTimer(totalMinutes);
            });

            pickerActions.appendChild(backButton);
            pickerActions.appendChild(confirmButton);
            pickerView.appendChild(pickerActions);
        }

        const actionDivider = document.createElement('div');
        actionDivider.className = 'sleepTimerPluginSubmenuDivider';
        menuView.appendChild(actionDivider);

        const actionBar = document.createElement('div');
        actionBar.className = 'sleepTimerPluginActionBar';
        const actionSegment = document.createElement('div');
        actionSegment.className = 'sleepTimerPluginActionSegment';
        actionSegment.setAttribute('role', 'group');
        actionSegment.setAttribute('aria-label', text('actionLabel'));

        const actionButtons = ['pause', 'stop'].map(function (actionKey) {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'sleepTimerPluginActionOption emby-button';
            option.dataset.action = actionKey;
            option.textContent = actionLabel(actionKey);
            option.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                if (state.busy || state.submenu?.closing) {
                    return;
                }
                if (state.selectedAction !== actionKey) {
                    state.selectedAction = actionKey;
                    renderSubmenuStatus();
                }
            });
            actionSegment.appendChild(option);
            return option;
        });
        actionBar.appendChild(actionSegment);
        menuView.appendChild(actionBar);

        container.appendChild(menuView);
        if (pickerView) {
            container.appendChild(pickerView);
        }
        scroller.appendChild(container);

        const onSheetClosing = function () {
            if (state.submenu && state.submenu.sheet === sheet) {
                state.submenu.closing = true;
            }
        };
        const onSheetClose = function () {
            cleanupSubmenuState();
        };
        sheet.addEventListener('closing', onSheetClosing, { once: true });
        sheet.addEventListener('close', onSheetClose, { once: true });

        state.submenu = {
            sheet: sheet,
            container: container,
            hiddenItems: hiddenItems,
            cancelWrap: cancelWrap,
            cancelRow: cancelRow,
            actionButtons: actionButtons,
            closing: false,
            onSheetClosing: onSheetClosing,
            onSheetClose: onSheetClose
        };

        renderSubmenuStatus();
        updateSubmenuBusyState();
        sheet.style.animation = 'none';
        compactSettingsSheetRows(sheet);
        adjustSettingsSheetPosition(sheet, anchorLayout, true);
        triggerSubmenuAnimation();

        loadStatus().catch(function (error) {
            console.warn('[Sleep Timer] Could not refresh status for submenu:', error);
        });
    }

    function renderSubmenuStatus() {
        if (!state.submenu) {
            return;
        }

        if (!state.submenu.sheet?.isConnected || !state.submenu.container?.isConnected) {
            cleanupSubmenuState();
            return;
        }

        const seconds = remainingSeconds();
        const active = state.status.isActive && seconds > 0;
        const paused = active && Boolean(state.status.isPaused);
        state.submenu.cancelWrap.hidden = !active;
        if (active) {
            const aside = state.submenu.cancelRow.querySelector('.sleepTimerPluginMenuAside');
            const label = paused
                ? formatRemaining(seconds) + ' · ' + text('statusPaused')
                : formatRemaining(seconds);
            aside.hidden = false;
            aside.classList.toggle('buttonActive', !paused);
            if (aside.textContent !== label) {
                aside.textContent = label;
            }
        }

        (state.submenu.actionButtons || []).forEach(function (button) {
            const selected = button.dataset.action === state.selectedAction;
            button.classList.toggle('is-selected', selected);
            button.classList.toggle('raised', selected);
            button.classList.toggle('button-submit', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
    }

    function updateSubmenuBusyState() {
        if (!state.submenu?.container) {
            return;
        }

        state.submenu.container.querySelectorAll('button').forEach(function (button) {
            button.disabled = state.busy;
        });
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
        renderSubmenuStatus();
    }

    function tick() {
        renderMenuEntries();
        if (state.submenu) {
            renderSubmenuStatus();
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
                open: function () {
                    const sheet = Array.from(document.querySelectorAll('.actionSheet'))
                        .find(actionSheetIsVisible);
                    if (sheet) {
                        openSubmenuInSheet(sheet, []);
                    } else if (state.settingsButton instanceof HTMLElement &&
                        document.contains(state.settingsButton)) {
                        state.settingsButton.click();
                    }
                },
                refresh: loadStatus,
                cancel: cancelTimer,
                diagnostics: function () {
                    return {
                        version: clientVersion(),
                        apiReady: apiClientReady(),
                        menuEntries: document.querySelectorAll(
                            '.sleepTimerPluginMenuItem').length,
                        submenuOpen: Boolean(state.submenu),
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
