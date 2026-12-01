// bug-install-banner-covers-chat (fresh verifier): Chrome may offer to install before the app's own (deferred) script
// runs. This classic script in <head> runs first: it cancels Chrome's banner and keeps the offer for the app's
// "Install Tallis" item (install-prompt.ts picks it up). A file, not inline: the chat's CSP allows only 'self' scripts.
window.addEventListener("beforeinstallprompt", function (event) { event.preventDefault(); window.__tallisInstallOffer = event; });
window.addEventListener("appinstalled", function () { window.__tallisInstallOffer = null; });
