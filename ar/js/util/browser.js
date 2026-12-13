// Which browser the page is in, for advice that fits it.

/**
 * What kind of browser this is: an iPhone or iPad (iPads say they are Macs,
 * but have a touch screen), and whether it's an app's built-in browser (the
 * one TikTok, Instagram and others open links in), which often can't use the
 * camera.
 */
export function browserKind(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints || 0) {
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const inApp = /FBAN|FBAV|FB_IAB|Instagram|musical_ly|TikTok|BytedanceWebview|Snapchat|\bLine\/|MicroMessenger|Twitter for/i.test(ua)
    || (ios && !/Safari\//.test(ua)) // an iOS app's own web view: Safari, Chrome and Firefox all say Safari/
    || /; wv\)/.test(ua);             // an Android app's web view
  return { ios, inApp };
}

export const OPEN_IN_BROWSER = 'This page is open inside another app, which may not let it use the camera: open it in Safari or Chrome (the app\'s ⋯ or share menu › Open in browser).';
