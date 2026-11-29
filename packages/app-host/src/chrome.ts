// Re-export shim: chrome collection lives in @physal/kernel, but plugins
// that render their own chrome regions (e.g. the dashboard's page
// slots) need `collectChrome` and may not import @ktb/app-host. This
// keeps the app-host/client surface stable for apps.
export {
	KNOWN_CHROME_REGIONS,
	chromeWhenMatches,
	collectChrome,
	unknownChromeRegions,
	warnUnknownChromeRegions,
} from "@physal/framework/kernel";
