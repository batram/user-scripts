// ==UserScript==
// @name         YouTube Kagi Summarize Button
// @namespace    http://tampermonkey.net
// @version      1.13
// @homepageURL  https://github.com/batram/user-scripts
// @supportURL   https://github.com/batram/user-scripts/issues
// @updateURL    https://raw.githubusercontent.com/batram/user-scripts/master/youtube-kagi-summarize.user.js
// @downloadURL  https://raw.githubusercontent.com/batram/user-scripts/master/youtube-kagi-summarize.user.js
// @description  Adds a Kagi Summarize button to YouTube (watch page + video "more actions" menus)
// @author       Your Name
// @match        https://www.youtube.com/*
// @icon         https://kagi.com/favicon.ico
// @grant        unsafeWindow
// @grant        GM_openInTab
// @run-at       document-end
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const TAG = '[Kagi]';
    console.log(TAG, 'userscript loaded');

    // ---------------------------------------------------------------------
    // Selectors
    // ---------------------------------------------------------------------
    const ACTION_BUTTON_SELECTOR = [
        'button[aria-label="More actions"]',
        'button[aria-label="Weitere Aktionen"]',
        'button.ytSpecButtonShapeNextIconButton',
    ].join(',');

    const VIDEO_CONTAINER_SELECTOR = [
        'yt-lockup-view-model',
        'yt-lockup-metadata-view-model',
        'yt-video-card-view-model',
        'yt-compact-video-view-model',
        'ytd-rich-grid-media',
        'ytd-rich-item-renderer',
        'ytd-compact-video-renderer',
        'ytd-video-renderer',
        'ytd-grid-video-renderer',
        'ytd-playlist-video-renderer',
        'ytd-reel-item-renderer',
    ].join(',');

    const VIDEO_LINK_SELECTOR = [
        'a#thumbnail[href]',
        'a.ytd-thumbnail[href]',
        'a[href*="/watch?"]',
        'a[href*="/shorts/"]',
        'a.yt-core-attributed-string__link[href]',
    ].join(',');

    const POPUP_MENU_SELECTOR = 'ytd-popup-container yt-list-view-model, tp-yt-iron-dropdown yt-list-view-model';
    const POPUP_CONTAINER_SELECTOR = 'ytd-popup-container, tp-yt-iron-dropdown';

    let lastClickedVideoUrl = '';
    let menuFrame = 0;

    // ---------------------------------------------------------------------
    // Helpers — no innerHTML anywhere (avoids CSP / Trusted Types sinks,
    // which behave differently between Chrome and Firefox)
    // ---------------------------------------------------------------------
    function el(tag, attrs, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(attrs || {})) {
            if (key === 'style') node.style.cssText = value;
            else if (key === 'class') node.className = value;
            else node.setAttribute(key, value);
        }
        for (const child of children) node.append(child);
        return node;
    }

    function kagiIcon() {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.style.cssText = 'width:20px;height:20px;fill:currentColor;pointer-events:none;';
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', 'M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z');
        svg.appendChild(path);
        return svg;
    }

    function cleanVideoUrl(url) {
        try {
            const u = new URL(url, location.origin);
            const v = u.searchParams.get('v');
            if (v) return 'https://www.youtube.com/watch?v=' + v;
            u.search = '';
            return u.href;
        } catch (e) {
            return url;
        }
    }

    // The item's click is handled in the capture phase, so YouTube's own
    // outside-click handler never runs and the menu would stay open.
    // Ask the dropdown to close itself, with keyboard/backdrop fallbacks for
    // popups that do not expose close().
    function pressEscape() {
        const event = new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
            composed: true,
        });
        // Legacy properties some handlers still read
        Object.defineProperty(event, 'keyCode', { get: () => 27 });
        Object.defineProperty(event, 'which', { get: () => 27 });
        document.dispatchEvent(event);
    }

    function closePopupMenu(anchorEl) {
        const dropdown = anchorEl.closest?.('tp-yt-iron-dropdown');

        if (dropdown && typeof dropdown.close === 'function') {
            dropdown.close();
            // A renderer can ignore close() while it re-renders — confirm on the
            // next frame and fall back to Escape if the menu is still up.
            requestAnimationFrame(() => {
                if (!dropdown.isConnected || !dropdown.opened) return;
                pressEscape();
            });
            return;
        }

        const backdrop = document.querySelector('tp-yt-iron-overlay-backdrop[opened]');
        if (backdrop) backdrop.click();
        else pressEscape();
    }

    function openKagiSummary(videoUrl) {
        if (!videoUrl) {
            console.warn(TAG, 'no video URL available');
            return;
        }
        const kagiUrl = 'https://kagi.com/summarizer?target_language=&summary=keypoints&length=medium&url='
            + encodeURIComponent(cleanVideoUrl(videoUrl));
        console.log(TAG, 'opening', kagiUrl);
        if (typeof GM_openInTab === 'function') {
            GM_openInTab(kagiUrl, { active: true, insert: true });
        } else {
            window.open(kagiUrl, '_blank');
        }
    }

    // ---------------------------------------------------------------------
    // 1. Watch page: button next to Like / Share / ...
    // ---------------------------------------------------------------------
    function injectWatchPageButton() {
        // Scope to the video actions row: info panels (content notices, clarification
        // boxes) above the title have their own ytd-menu-renderer that would match first
        const actionsMenu = document.querySelector(
            'ytd-watch-metadata #actions #top-level-buttons-computed, '
            + 'ytd-watch-metadata #actions ytd-menu-renderer #items'
        );
        if (!actionsMenu || actionsMenu.querySelector('.kagi-watch-btn')) return;

        const button = el('button', {
            class: 'yt-spec-button-shape-next yt-spec-button-shape-next--tonal yt-spec-button-shape-next--mono yt-spec-button-shape-next--size-m yt-spec-button-shape-next--icon-leading',
            title: 'Summarize with Kagi',
            'aria-label': 'Summarize with Kagi',
            style: 'margin-left:8px;border-radius:18px;display:inline-flex;flex-direction:row;align-items:center;justify-content:center;height:36px;padding:0 16px;white-space:nowrap;cursor:pointer;',
        },
            el('div', { style: 'margin-right:6px;display:flex;align-items:center;justify-content:center;pointer-events:none;' }, kagiIcon()),
            el('span', { style: 'font-size:14px;font-weight:500;line-height:36px;display:inline-block;pointer-events:none;' }, 'Summarize'),
        );

        const container = el('div', {
            class: 'kagi-watch-btn style-scope ytd-menu-renderer',
            style: 'display:inline-flex;align-items:center;',
        }, button);

        container.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openKagiSummary(location.href);
        }, true);

        actionsMenu.appendChild(container);
        console.log(TAG, 'watch page button injected');
    }

    // ---------------------------------------------------------------------
    // 2. Remember which video's "more actions" button was pressed
    // ---------------------------------------------------------------------
    const MORE_ACTIONS_LABELS = ['More actions', 'Weitere Aktionen'];

    function removeInjectedMenuItems() {
        document.querySelectorAll('.kagi-dropdown-item').forEach((n) => n.remove());
    }

    document.addEventListener('pointerdown', (event) => {
        let target = event.target;
        if (target && target.nodeType !== 1) target = target.parentElement;
        if (!target) return;

        // Clicking our own item must not reset the context before its click handler runs
        if (target.closest('.kagi-dropdown-item')) return;

        // A press on a native menu item must not remove our row: doing so between
        // pointerdown and pointerup shifts the list, the release lands on a different
        // element and YouTube's click never fires. Leave the popup untouched; the item
        // is cleaned up on the next press outside the popup.
        if (target.closest(POPUP_CONTAINER_SELECTOR)) return;

        // Any other press opens a different (or no) popup — drop stale context and items
        cancelAnimationFrame(menuFrame);
        lastClickedVideoUrl = '';
        removeInjectedMenuItems();

        const actionButton = target.closest(ACTION_BUTTON_SELECTOR);
        if (!actionButton) return;

        const videoContainer = actionButton.closest(VIDEO_CONTAINER_SELECTOR);
        if (videoContainer) {
            const anchor = videoContainer.querySelector(VIDEO_LINK_SELECTOR);
            lastClickedVideoUrl = anchor && anchor.href ? anchor.href : '';
        } else if (location.pathname === '/watch'
            && MORE_ACTIONS_LABELS.includes(actionButton.getAttribute('aria-label') || '')) {
            // Watch page's own "More actions" button (not the subscribe bell, share, etc.)
            lastClickedVideoUrl = location.href;
        }
        console.log(TAG, 'context video:', lastClickedVideoUrl || '(none)');
    }, true);

    // ---------------------------------------------------------------------
    // 3. Add "Summarize with Kagi" entry to the popup context menu
    // ---------------------------------------------------------------------
    // YouTube can reuse a hidden list. Wait for the opened menu to have
    // layout, then insert once. DOM mutations must never re-arm insertion.
    document.addEventListener('click', (event) => {
        if (!lastClickedVideoUrl) return;
        if (!event.target.closest?.(ACTION_BUTTON_SELECTOR)) return;
        const videoUrl = lastClickedVideoUrl;
        lastClickedVideoUrl = '';
        const deadline = performance.now() + 1500;
        menuFrame = requestAnimationFrame(function waitForMenu() {
            for (const menu of document.querySelectorAll(POPUP_MENU_SELECTOR)) {
                if (!menu.offsetWidth || !menu.firstElementChild) continue;
                injectDropdownMenuButton(menu, videoUrl);
                return;
            }
            if (performance.now() < deadline) menuFrame = requestAnimationFrame(waitForMenu);
        });
    }, true);

    function injectDropdownMenuButton(popupMenu, videoUrl) {
        if (popupMenu.querySelector('.kagi-dropdown-item')) return;
        // YouTube's custom list item resets its classes when connected.
        const menuItem = el('div', {
            class: 'kagi-dropdown-item ytListItemViewModelHost',
            role: 'menuitem',
            tabindex: '0',
            style: 'cursor:pointer;',
        },
            el('div', {
                class: 'ytListItemViewModelLayoutWrapper ytListItemViewModelContainer ytListItemViewModelCompact ytListItemViewModelTappable ytListItemViewModelInPopup ytListItemViewModelNoTrailingText',
                style: 'pointer-events:none;',
            },
                el('div', { class: 'ytListItemViewModelMainContainer' },
                    el('div', { class: 'ytListItemViewModelImageContainer ytListItemViewModelLeading', 'aria-hidden': 'true' },
                        el('span', {
                            class: 'ytIconWrapperHost ytListItemViewModelAccessory ytListItemViewModelImage',
                            style: 'display:flex;align-items:center;justify-content:center;color:var(--yt-spec-text-primary);',
                        }, kagiIcon()),
                    ),
                    el('button', { class: 'ytButtonOrAnchorHost ytButtonOrAnchorButton ytListItemViewModelButtonOrAnchor ytListItemViewModelTextWrapper' },
                        el('div', {},
                            el('div', { class: 'ytListItemViewModelTitleWrapper' },
                                el('span', {
                                    class: 'ytAttributedStringHost ytListItemViewModelTitle ytAttributedStringWhiteSpacePreWrap',
                                    role: 'text',
                                    style: 'font-size:14px;color:var(--yt-spec-text-primary);',
                                }, 'Summarize with Kagi'),
                            ),
                        ),
                    ),
                ),
            ),
        );

        menuItem.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            // Close the menu before opening the tab, so the popup never lingers
            // behind the new one (and focus restoration cannot fight the tab).
            closePopupMenu(popupMenu);
            menuItem.remove();
            openKagiSummary(videoUrl);
        }, true);

        popupMenu.insertBefore(menuItem, popupMenu.firstChild);
        console.log(TAG, 'dropdown item injected');
    }

    // ---------------------------------------------------------------------
    // Observe SPA DOM changes
    // ---------------------------------------------------------------------
    function tick() {
        if (location.pathname === '/watch') injectWatchPageButton();
    }

    const observer = new MutationObserver(tick);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    tick();
})();
