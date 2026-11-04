// ==UserScript==
// @name         TikTok "Not interested" Hotkey
// @namespace    http://tampermonkey.net
// @version      1.3
// @homepageURL  https://github.com/batram/user-scripts
// @supportURL   https://github.com/batram/user-scripts/issues
// @updateURL    https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @downloadURL  https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @description  Press 0 on the TikTok feed to mark the current video as "Not interested" (opens the "..." menu and clicks the item for you)
// @author       mjb
// @match        https://www.tiktok.com/*
// @icon         https://www.tiktok.com/favicon.ico
// @grant        none
// @run-at       document-end
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const HOTKEY = '0';          // plain key, no modifiers
    const POPOVER_TIMEOUT = 1500; // ms to wait for the "..." popover to render

    // Selectors observed on tiktok.com/foryou (2026-09):
    //   article[data-e2e="recommend-list-item-container"]   one feed item
    //   button[data-e2e="more-menu-icon"]                   the "..." button (2026-11: outside the
    //                                                       article, in the shared player column)
    //   .TUXPopover-popover--open                           the open popover
    //   [data-e2e="more-menu-popover_not-interested"]       the menu item
    const ARTICLE_SEL = 'article[data-e2e="recommend-list-item-container"]';
    const MORE_SEL = 'button[data-e2e="more-menu-icon"]';
    const POPOVER_SEL = '.TUXPopover-popover--open';
    const ITEM_SEL = '[data-e2e="more-menu-popover_not-interested"]';

    function isTypingTarget(el) {
        if (!el) return false;
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    }

    // The feed item the user is looking at: prefer the one whose video is playing,
    // fall back to the one closest to the top of the viewport.
    function currentArticle() {
        const articles = [...document.querySelectorAll(ARTICLE_SEL)];
        if (!articles.length) return null;
        const playing = articles.find((a) => {
            const v = a.querySelector('video');
            return v && !v.paused && !v.ended;
        });
        if (playing) return playing;
        return articles.reduce((best, a) => {
            const d = Math.abs(a.getBoundingClientRect().top);
            return d < best.d ? { a, d } : best;
        }, { a: null, d: Infinity }).a;
    }

    function waitFor(selector, timeout) {
        return new Promise((resolve) => {
            const found = document.querySelector(selector);
            if (found) return resolve(found);
            const obs = new MutationObserver(() => {
                const el = document.querySelector(selector);
                if (el) { obs.disconnect(); clearTimeout(t); resolve(el); }
            });
            // The popover node persists and only toggles its "--open" class, so watch attributes too.
            obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
            const t = setTimeout(() => { obs.disconnect(); resolve(null); }, timeout);
        });
    }

    let busy = false;

    async function markNotInterested() {
        if (busy) return;
        busy = true;
        try {
            const article = currentArticle();
            // Older layout: each article has its own "...". Current layout (2026-11) renders one shared
            // player column (data-e2e="anchoring-playback-chrome") outside the articles, and
            // single-video pages have no article at all; in both cases take the page's "...".
            const more = (article && article.querySelector(MORE_SEL)) || document.querySelector(MORE_SEL);
            if (!more) { console.warn('[tiktok-not-interested] no "..." button found'); return; }

            if (more.getAttribute('aria-expanded') !== 'true') more.click();

            // Wait for the item itself, not just the popover: TikTok sets "--open" on an empty
            // popover a few ms before rendering its menu items.
            const item = await waitFor(`${POPOVER_SEL} ${ITEM_SEL}`, POPOVER_TIMEOUT);
            if (!item) {
                console.warn('[tiktok-not-interested] "Not interested" item not found');
                if (more.getAttribute('aria-expanded') === 'true') more.click(); // close it again
                return;
            }
            item.click();
        } finally {
            busy = false;
        }
    }

    document.addEventListener('keydown', (e) => {
        if (e.key.toLowerCase() !== HOTKEY) return;
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        markNotInterested();
    }, true);
})();
