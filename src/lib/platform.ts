/** True where the ⌘ key exists: macOS, and iPadOS/iOS with a keyboard attached. */
export function isApplePlatform(nav: Pick<Navigator, 'platform' | 'userAgent'> = navigator): boolean {
	return /mac|iphone|ipad|ipod/i.test(nav.platform || nav.userAgent)
}
