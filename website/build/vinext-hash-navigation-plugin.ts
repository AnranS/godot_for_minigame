import type { Plugin } from "vite";

const POPSTATE_BLOCK = `	window.addEventListener("popstate", (event) => {
		notifyAppRouterTransitionStart(window.location.href, "traverse");
		const pendingNavigation = window.__VINEXT_RSC_NAVIGATE__?.(window.location.href, 0, "traverse") ?? Promise.resolve();
		window.__VINEXT_RSC_PENDING__ = pendingNavigation;
		pendingNavigation.finally(() => {
			restorePopstateScrollPosition(event.state);
			if (window.__VINEXT_RSC_PENDING__ === pendingNavigation) window.__VINEXT_RSC_PENDING__ = null;
		});
	});`;

const NAVIGATE_DECL = `	window.__VINEXT_RSC_NAVIGATE__ = async function navigateRsc(`;

const PATCHED_NAVIGATE_DECL = `	let lastDocumentLocation = window.location.pathname + window.location.search;
	window.__VINEXT_RSC_NAVIGATE__ = async function navigateRsc(`;

const PATCHED_POPSTATE_BLOCK = `	window.addEventListener("popstate", (event) => {
		const nextDocumentLocation = window.location.pathname + window.location.search;
		if (nextDocumentLocation === lastDocumentLocation) {
			if (event.state && typeof event.state === "object" && "__vinext_scrollY" in event.state) {
				restorePopstateScrollPosition(event.state);
			} else if (window.location.hash) {
				const fragment = decodeHashFragment(window.location.hash.slice(1));
				if (fragment === "" || fragment === "top") {
					window.scrollTo(0, 0);
				} else {
					const target = document.getElementById(fragment) ?? document.getElementsByName(fragment)[0];
					target?.scrollIntoView();
				}
			} else {
				window.scrollTo(0, 0);
			}
			return;
		}
		lastDocumentLocation = nextDocumentLocation;
		notifyAppRouterTransitionStart(window.location.href, "traverse");
		const pendingNavigation = window.__VINEXT_RSC_NAVIGATE__?.(window.location.href, 0, "traverse") ?? Promise.resolve();
		window.__VINEXT_RSC_PENDING__ = pendingNavigation;
		pendingNavigation.finally(() => {
			restorePopstateScrollPosition(event.state);
			if (window.__VINEXT_RSC_PENDING__ === pendingNavigation) window.__VINEXT_RSC_PENDING__ = null;
		});
	});`;

const HARD_NAV_LINE = `					window.location.href = hardNavTarget;`;

const PATCHED_HARD_NAV_LINE = `					const hardNavUrl = new URL(hardNavTarget, window.location.origin);
					if (hardNavUrl.pathname + hardNavUrl.search === window.location.pathname + window.location.search && hardNavUrl.hash === window.location.hash) return;
					window.location.href = hardNavTarget;`;

const COMMIT_CACHED_LINE = `					await renderNavigationPayload(cachedPayload, cachedNavigationSnapshot, currentHref, navId, currentHistoryMode, cachedParams, requestPreviousNextUrl, pendingRouterState, toActionType(navigationKind), toOperationLane(navigationKind));`;
const PATCHED_COMMIT_CACHED_LINE = `					if (await renderNavigationPayload(cachedPayload, cachedNavigationSnapshot, currentHref, navId, currentHistoryMode, cachedParams, requestPreviousNextUrl, pendingRouterState, toActionType(navigationKind), toOperationLane(navigationKind)) === "committed") lastDocumentLocation = url.pathname + url.search;`;

const COMMIT_FRESH_LINE = `				if (await renderNavigationPayload(rscPayload, navigationSnapshot, currentHref, navId, currentHistoryMode, navParams, requestPreviousNextUrl, pendingRouterState, toActionType(navigationKind), toOperationLane(navigationKind)) !== "committed") return;`;
const PATCHED_COMMIT_FRESH_LINE = `				if (await renderNavigationPayload(rscPayload, navigationSnapshot, currentHref, navId, currentHistoryMode, navParams, requestPreviousNextUrl, pendingRouterState, toActionType(navigationKind), toOperationLane(navigationKind)) !== "committed") return;
				lastDocumentLocation = url.pathname + url.search;`;

/**
 * Work around a vinext 0.0.50 static-export bug where clicking any in-page
 * `#hash` anchor fires `popstate`, triggering an RSC fetch for `*.rsc`.
 * Static hosts like GitHub Pages serve `.rsc` as `application/octet-stream`,
 * causing vinext to fall back to `window.location.href = sameUrlWithHash`,
 * which re-fires `popstate` in an infinite loop until Chrome throttles all
 * further navigation on the tab.
 */
export function vinextHashNavigationFix(): Plugin {
  return {
    name: "vinext-hash-navigation-fix",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replaceAll("\\", "/").split("?", 1)[0];
      if (!normalized.endsWith("/vinext/dist/server/app-browser-entry.js")) {
        return null;
      }
      if (!code.includes(NAVIGATE_DECL)) {
        throw new Error(
          "[vinext-hash-navigation-fix] Expected __VINEXT_RSC_NAVIGATE__ declaration not found in vinext app-browser-entry.js."
        );
      }
      if (!code.includes(POPSTATE_BLOCK)) {
        throw new Error(
          "[vinext-hash-navigation-fix] Expected popstate handler not found in vinext app-browser-entry.js; verify whether vinext fixed same-document hash popstate upstream."
        );
      }
      if (!code.includes(HARD_NAV_LINE)) {
        throw new Error(
          "[vinext-hash-navigation-fix] Expected hard-navigation fallback not found in vinext app-browser-entry.js."
        );
      }

      let patched = code
        .replace(NAVIGATE_DECL, PATCHED_NAVIGATE_DECL)
        .replace(POPSTATE_BLOCK, PATCHED_POPSTATE_BLOCK)
        .replace(HARD_NAV_LINE, PATCHED_HARD_NAV_LINE);
      if (patched.includes(COMMIT_CACHED_LINE)) {
        patched = patched.replace(COMMIT_CACHED_LINE, PATCHED_COMMIT_CACHED_LINE);
      }
      if (patched.includes(COMMIT_FRESH_LINE)) {
        patched = patched.replace(COMMIT_FRESH_LINE, PATCHED_COMMIT_FRESH_LINE);
      }
      return { code: patched, map: null };
    },
  };
}
