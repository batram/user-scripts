// ==UserScript==
// @name         TikTok "Not interested" Hotkey
// @namespace    http://tampermonkey.net
// @version      1.6
// @homepageURL  https://github.com/batram/user-scripts
// @supportURL   https://github.com/batram/user-scripts/issues
// @updateURL    https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @downloadURL  https://raw.githubusercontent.com/batram/user-scripts/master/tiktok-not-interested-hotkey.user.js
// @description  Press 0 on the TikTok feed to mark the current video as "Not interested"; press Numpad 1 to block the video's creator; LIVE streams on the For You feed are skipped automatically; shows each video's publish date and time next to the creator's name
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
    const AUTO_SKIP_LIVE = true;        // skip LIVE streams on the For You feed
    const SHOW_PUBLISH_TIME = true;     // show the video's publish date and time beside the creator's name
    const POPOVER_TIMEOUT = 1500;       // ms to wait for the "..." popover to render
    const PROFILE_TIMEOUT = 15000;      // ms to wait for the hidden profile page to load

    // Selectors observed on tiktok.com/foryou (2026-09):
    //   article[data-e2e="recommend-list-item-container"]   one feed item
    //   button[data-e2e="more-menu-icon"]                   the "..." button (2026-11: outside the
    //                                                       article, in the shared player column)
    //   .TUXPopover-popover--open                           the open popover
    //   [data-e2e="more-menu-popover_not-interested"]       the menu item
    //   a[data-e2e="video-author-avatar"]                   creator avatar, href="/@handle"
    //   button[data-e2e="feed-navigation-next"]             the feed's "next video" arrow
    // A LIVE stream in the feed (2026-11) is an ordinary article that has, instead of like-icon etc.:
    //   [data-e2e="live-like-icon"], [data-e2e="live-share-icon"]
    //   a[href^="/@handle/live"]                            "Click to watch LIVE" link
    //   div[class*="RecommendLivePlayer"]                   the live player
    // On a profile page (2026-11):
    //   button[data-e2e="user-more"]                        the "..." (Actions) button
    //   popover [role=button] with text "Block"             the menu item (no data-e2e of its own)
    //   button[data-e2e="block-popup-block-btn"]            "Block" in the confirm dialog
    // Creator row / publish time (2026-12):
    //   [data-e2e="cinema-creator-identity"]                feed overlay's avatar + username + Follow row
    //                                                       (outside the article, in the shared player)
    //   [data-e2e="feed-video"] a[href^="/@"]                video detail page's inline username link;
    //                                                       TikTok puts its own relative-date <span> next to it
    // The feed sets hideCreateTime on the item, so the date is not in the DOM. The item's createTime
    // (Unix seconds) is still available on the React fiber props (memoizedProps.item); video detail
    // pages also expose it in window.__$UNIVERSAL_DATA$__["__DEFAULT_SCOPE__"]["webapp.video-detail"].
    const ARTICLE_SEL = 'article[data-e2e="recommend-list-item-container"]';
    const MORE_SEL = 'button[data-e2e="more-menu-icon"]';
    const POPOVER_SEL = '.TUXPopover-popover--open';
    const ITEM_SEL = '[data-e2e="more-menu-popover_not-interested"]';
    const AVATAR_SEL = 'a[data-e2e="video-author-avatar"]';
    const USER_MORE_SEL = 'button[data-e2e="user-more"]';
    const BLOCK_CONFIRM_SEL = 'button[data-e2e="block-popup-block-btn"]';
    const NEXT_SEL = 'button[data-e2e="feed-navigation-next"]';
    // Not the /live link alone: a normal video's avatar links there too while its creator is streaming.
    const LIVE_SEL = '[data-e2e="live-like-icon"], [data-e2e="live-share-icon"], [class*="RecommendLivePlayer"]';
    const IDENTITY_SEL = '[data-e2e="cinema-creator-identity"]';
    const VIDEO_SEL = '[data-e2e="feed-video"]';
    const PUBLISH_ATTR = 'data-tt-publish-time';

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

    // The feed item filling the viewport. Unlike currentArticle() this ignores playback state:
    // a LIVE item's player is not a plain <video> and a paused video must still count.
    function visibleArticle() {
        let best = null, bestD = Infinity;
        for (const a of document.querySelectorAll(ARTICLE_SEL)) {
            const d = Math.abs(a.getBoundingClientRect().top);
            if (d < bestD) { best = a; bestD = d; }
        }
        return best && bestD < innerHeight / 2 ? best : null;
    }

    // Each LIVE is skipped once, keyed by its /@handle/live link, so scrolling back up to one
    // on purpose leaves it alone.
    const skippedLives = new Set();

    function skipLiveIfShown() {
        if (!/^\/(foryou)?$/.test(location.pathname)) return;
        const article = visibleArticle();
        const marker = article && article.querySelector(LIVE_SEL);
        if (!marker) return;
        const link = article.querySelector('a[href*="/live"]');
        const key = (link && link.getAttribute('href').split('?')[0]) || article.dataset.scrollIndex || '';
        if (skippedLives.has(key)) return;
        const next = document.querySelector(NEXT_SEL);
        if (!next || next.disabled) return;
        skippedLives.add(key);
        log(`skipping LIVE ${key}`);
        next.click();
    }

    const publishDateFormat = new Intl.DateTimeFormat(undefined, {
        year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    const publishFullDateFormat = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'full', timeStyle: 'long',
    });

    function publishDate(item) {
        const seconds = Number(item && item.createTime);
        return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
    }

    // TikTok's feed data is not in the DOM scripts; React keeps the item on the fiber props of the
    // creator row. Walk from start up through DOM parents and fiber returns to find it.
    function reactItem(start) {
        for (let node = start; node; node = node.parentElement) {
            const key = Object.keys(node).find((k) =>
                k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
            if (!key) continue;
            let fiber = node[key];
            for (let depth = 0; fiber && depth < 100; depth++, fiber = fiber.return) {
                const props = fiber.memoizedProps;
                if (!props) continue;
                for (const item of [props.item, props.itemStruct, props.itemInfo && props.itemInfo.itemStruct]) {
                    if (item && publishDate(item)) return item;
                }
            }
        }
        return null;
    }

    function detailPageItem() {
        const scope = window.__$UNIVERSAL_DATA$__ && window.__$UNIVERSAL_DATA$__.__DEFAULT_SCOPE__;
        const detail = scope && scope['webapp.video-detail'];
        return (detail && detail.itemInfo && detail.itemInfo.itemStruct) || null;
    }

    function writePublishTime(el, date) {
        const text = `· ${publishDateFormat.format(date)}`;
        if (el.textContent !== text) el.textContent = text;
        const title = `Published ${publishFullDateFormat.format(date)}`;
        if (el.title !== title) el.title = title;
        if (!el.hasAttribute(PUBLISH_ATTR)) el.setAttribute(PUBLISH_ATTR, '');
    }

    function newPublishTime() {
        const el = document.createElement('span');
        el.setAttribute(PUBLISH_ATTR, '');
        el.style.cssText = 'color:rgba(255,255,255,.7);font-size:14px;font-weight:400;line-height:1.2;' +
            'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;flex:0 1 auto;min-width:0';
        return el;
    }

    // Shared feed overlay: insert after the username wrapper, before the Follow button.
    function syncIdentityPublishTime() {
        const identity = document.querySelector(IDENTITY_SEL);
        if (!identity) return;
        const link = [...identity.querySelectorAll('a[href^="/@"]')].find((a) => a.textContent.trim());
        if (!link) return;
        const item = reactItem(link) || reactItem(identity);
        if (!item) return; // React hasn't caught up yet; keep any label already shown.
        const date = publishDate(item);
        let label = identity.querySelector(`[${PUBLISH_ATTR}]`);
        if (!date) { if (label) label.remove(); return; }
        let anchor = link;
        while (anchor.parentElement && anchor.parentElement !== identity) anchor = anchor.parentElement;
        if (!label) label = newPublishTime();
        if (label.parentElement !== anchor.parentElement || label.previousElementSibling !== anchor) {
            anchor.after(label);
        }
        writePublishTime(label, date);
    }

    // Video detail pages and the older per-article overlay: reuse TikTok's adjacent date <span>
    // when present, else add one after the username link.
    function syncArticlePublishTimes() {
        const videoId = (location.pathname.match(/\/video\/(\d+)/) || [])[1];
        for (const video of document.querySelectorAll(`${ARTICLE_SEL} ${VIDEO_SEL}`)) {
            const link = [...video.querySelectorAll('a[href^="/@"]')].find((a) => a.textContent.trim());
            if (!link) continue;
            let date = publishDate(reactItem(link));
            if (!date && videoId) {
                const article = video.closest(ARTICLE_SEL);
                const detail = detailPageItem();
                if (detail && String(detail.id) === videoId && article && article.querySelector('[data-e2e="video-desc"]')) {
                    date = publishDate(detail);
                }
            }
            if (!date) continue;
            const next = link.nextElementSibling;
            const label = next && next.tagName === 'SPAN' &&
                (next.hasAttribute(PUBLISH_ATTR) || next.textContent.trim().startsWith('·'))
                ? next : newPublishTime();
            if (label !== next) link.after(label);
            writePublishTime(label, date);
        }
    }

    function syncPublishTimes() {
        syncIdentityPublishTime();
        syncArticlePublishTimes();
    }

    function tick() {
        if (AUTO_SKIP_LIVE) skipLiveIfShown();
        if (SHOW_PUBLISH_TIME) syncPublishTimes();
    }

    if (AUTO_SKIP_LIVE || SHOW_PUBLISH_TIME) {
        if (SHOW_PUBLISH_TIME) syncPublishTimes();
        setInterval(tick, 500);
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
