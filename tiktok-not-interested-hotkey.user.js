// ==UserScript==
// @name         TikTok "Not interested" Hotkey
// @namespace    http://tampermonkey.net
// @version      1.4
// @homepageURL  https://github.com/batram/user-scripts
// @supportURL   https://github.com/batram/user-scripts/issues
// @updateURL    https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @downloadURL  https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @description  Press 0 on the TikTok feed to mark the current video as "Not interested"; press Numpad 1 to block the video's creator
// @author       mjb
// @match        https://www.tiktok.com/*
// @icon         https://www.tiktok.com/favicon.ico
// @grant        none
// @run-at       document-end
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const HOTKEY = '0';                 // e.key, no modifiers: mark "Not interested"
    const BLOCK_HOTKEY = 'Numpad1';     // e.code, no modifiers: block the creator (null disables it)
    const POPOVER_TIMEOUT = 1500;       // ms to wait for the "..." popover to render
    const PROFILE_TIMEOUT = 15000;      // ms to wait for the hidden profile page to load

    // Selectors observed on tiktok.com/foryou (2026-09):
    //   article[data-e2e="recommend-list-item-container"]   one feed item
    //   button[data-e2e="more-menu-icon"]                   the "..." button (2026-11: outside the
    //                                                       article, in the shared player column)
    //   .TUXPopover-popover--open                           the open popover
    //   [data-e2e="more-menu-popover_not-interested"]       the menu item
    //   a[data-e2e="video-author-avatar"]                   creator avatar, href="/@handle"
    // On a profile page (2026-11):
    //   button[data-e2e="user-more"]                        the "..." (Actions) button
    //   popover [role=button] with text "Block"             the menu item (no data-e2e of its own)
    //   button[data-e2e="block-popup-block-btn"]            "Block" in the confirm dialog
    const ARTICLE_SEL = 'article[data-e2e="recommend-list-item-container"]';
    const MORE_SEL = 'button[data-e2e="more-menu-icon"]';
    const POPOVER_SEL = '.TUXPopover-popover--open';
    const ITEM_SEL = '[data-e2e="more-menu-popover_not-interested"]';
    const AVATAR_SEL = 'a[data-e2e="video-author-avatar"]';
    const USER_MORE_SEL = 'button[data-e2e="user-more"]';
    const BLOCK_CONFIRM_SEL = 'button[data-e2e="block-popup-block-btn"]';

    const log = (...a) => console.warn('[tiktok-not-interested]', ...a);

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

    // Resolve with the first truthy result of find(), re-checked on every DOM change in doc.
    function waitUntil(find, timeout, doc = document) {
        return new Promise((resolve) => {
            const found = find();
            if (found) return resolve(found);
            const obs = new MutationObserver(() => {
                const el = find();
                if (el) { obs.disconnect(); clearTimeout(t); resolve(el); }
            });
            // The popover node persists and only toggles its "--open" class, so watch attributes too.
            obs.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
            const t = setTimeout(() => { obs.disconnect(); resolve(null); }, timeout);
        });
    }

    const waitFor = (selector, timeout, doc = document) => waitUntil(() => doc.querySelector(selector), timeout, doc);

    function toast(text) {
        const el = document.createElement('div');
        el.textContent = text;
        el.style.cssText = 'position:fixed;left:50%;bottom:40px;transform:translateX(-50%);z-index:2147483647;' +
            'background:rgba(0,0,0,.85);color:#fff;padding:10px 18px;border-radius:8px;font:14px sans-serif;pointer-events:none';
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 2500);
    }

    let busy = false;

    async function markNotInterested() {
        const article = currentArticle();
        // Older layout: each article has its own "...". Current layout (2026-11) renders one shared
        // player column (data-e2e="anchoring-playback-chrome") outside the articles, and
        // single-video pages have no article at all; in both cases take the page's "...".
        const more = (article && article.querySelector(MORE_SEL)) || document.querySelector(MORE_SEL);
        if (!more) { log('no "..." button found'); return; }

        if (more.getAttribute('aria-expanded') !== 'true') more.click();

        // Wait for the item itself, not just the popover: TikTok sets "--open" on an empty
        // popover a few ms before rendering its menu items.
        const item = await waitFor(`${POPOVER_SEL} ${ITEM_SEL}`, POPOVER_TIMEOUT);
        if (!item) {
            log('"Not interested" item not found');
            if (more.getAttribute('aria-expanded') === 'true') more.click(); // close it again
            return;
        }
        item.click();
    }

    // Handle of the current video's creator: avatar link in the feed, else the /@handle/video/ URL.
    function currentHandle() {
        const article = currentArticle();
        const avatar = (article && article.querySelector(AVATAR_SEL)) || document.querySelector(AVATAR_SEL);
        const href = (avatar && avatar.getAttribute('href')) || location.pathname;
        const m = href.match(/\/@([^/?#]+)/);
        return m ? decodeURIComponent(m[1]) : null;
    }

    // The feed has no Block entry, so block from the creator's profile page, loaded in a hidden
    // same-origin iframe (TikTok sends X-Frame-Options: SAMEORIGIN) so the feed keeps its place.
    async function blockCreator() {
        const handle = currentHandle();
        if (!handle) { log('could not find the creator of the current video'); return; }
        toast(`Blocking @${handle}…`);

        const frame = document.createElement('iframe');
        frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:900px;border:0';
        frame.src = `/@${encodeURIComponent(handle)}`;
        document.body.appendChild(frame);
        try {
            await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
            const doc = frame.contentDocument;

            const userMore = await waitFor(USER_MORE_SEL, PROFILE_TIMEOUT, doc);
            if (!userMore) { log(`@${handle}: profile "..." button not found`); toast(`Block failed: @${handle}`); return; }
            userMore.click();

            const blockItem = await waitUntil(() => [...doc.querySelectorAll(`${POPOVER_SEL} [role=button]`)]
                .find((b) => b.textContent.trim() === 'Block'), POPOVER_TIMEOUT, doc);
            if (!blockItem) { log(`@${handle}: "Block" menu item not found (already blocked?)`); toast(`Block failed: @${handle}`); return; }
            blockItem.click();

            const confirm = await waitFor(BLOCK_CONFIRM_SEL, POPOVER_TIMEOUT, doc);
            if (!confirm) { log(`@${handle}: block confirm button not found`); toast(`Block failed: @${handle}`); return; }
            confirm.click();

            // The dialog closes once the request has gone through; give it a moment before tearing down.
            await waitUntil(() => !doc.querySelector(BLOCK_CONFIRM_SEL), 5000, doc);
            toast(`Blocked @${handle}`);
        } finally {
            setTimeout(() => frame.remove(), 1000);
        }
    }

    async function run(action) {
        if (busy) return;
        busy = true;
        try { await action(); } finally { busy = false; }
    }

    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (isTypingTarget(e.target)) return;
        let action;
        if (BLOCK_HOTKEY && e.code === BLOCK_HOTKEY) action = blockCreator;
        else if (e.key.toLowerCase() === HOTKEY) action = markNotInterested;
        else return;
        e.preventDefault();
        e.stopPropagation();
        run(action);
    }, true);
})();
