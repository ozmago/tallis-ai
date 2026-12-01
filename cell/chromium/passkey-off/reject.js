// bug-cell-passkey-dialog-stuck (BUGS FS-5, 2026-11-08: a shop's sign-in asked for a passkey and Chromium's own "Use your
// security key" dialog waited over the page, where the person on the live screen cannot answer it). A cell's browser has
// no passkey or security key: every request for one fails at once as the platform's own "not allowed" does, so the page
// shows its own way on (a password, a code). Runs in the page's own world at document start, in every frame.
(() => {
  const notAllowed = () => Promise.reject(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
  // On the prototype (the verifier: a page calling CredentialsContainer.prototype.get directly, or deleting an instance's
  // own copy, still reached the browser). Every get and create, not only passkeys: a saved-password chooser, a "sign in
  // with" prompt or a code request would each be a browser window the live screen cannot answer either.
  try {
    const proto = window.CredentialsContainer && window.CredentialsContainer.prototype;
    if (proto) {
      Object.defineProperty(proto, "get", { value: function get() { return notAllowed(); }, configurable: true, writable: true });
      Object.defineProperty(proto, "create", { value: function create() { return notAllowed(); }, configurable: true, writable: true });
    }
  } catch (e) { /* the page keeps working */ }
  try {
    const PKC = window.PublicKeyCredential;
    if (PKC) {
      PKC.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
      PKC.isConditionalMediationAvailable = () => Promise.resolve(false);
      if (typeof PKC.getClientCapabilities === "function") PKC.getClientCapabilities = () => Promise.resolve({});
    }
  } catch (e) { /* the page keeps working */ }
})();
