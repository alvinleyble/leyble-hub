# Patches to installed packages

`npm install` / `npm ci` apply every patch here through `patch-package` (the `postinstall`
script in `client/package.json`).

## `@capacitor+android+8.4.0.patch`

**Why it exists.** After the app reloads its page (every signed-out start, and every 401 —
`client/src/api/client.js`), Capacitor hands the new page's first plugin call to the plugin
thread one line *before* it points its reply channel at the new page
(`MessageHandler.java`, `postMessage(...)` then `javaScriptReplyProxy = replyProxy`). A fast
answer goes to the page that was just replaced and is dropped. That first call is
`App.getInfo`, which `AppInfoGate` waits on, so the app sat on its start-up spinner forever.
The patch stores the reply channel first, and marks the field `volatile` so an answer sent
from any other thread also sees the current page's channel. Nothing else in Capacitor changes.

- Bug: https://github.com/ionic-team/capacitor/issues/8616
- Proposed upstream fix: https://github.com/ionic-team/capacitor/pull/8383

**Guard.** `client/android/app/build.gradle` (`verifyCapacitorReplyProxyPatch`) fails every
Android build when the installed `MessageHandler.java` does not store the channel first — the
patch missing, skipped (install scripts off) or no longer applying.

**When updating Capacitor.**

- If the new published version already stores the reply channel before `postMessage` (the
  upstream fix landed), **delete this patch and that Gradle guard**.
- Otherwise re-make the patch against the new version (edit the two lines in
  `node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/MessageHandler.java`,
  then `npx patch-package @capacitor/android --include 'MessageHandler\.java$'`) and delete the
  old `.patch` file.

The `getAppInfo()` time limit and retry in `client/src/version/appVersion.js` stays either way:
it is the safety net for that one call, not part of this patch.
