// google-connect lane: the one file that binds Tallis's account tools to Google's own API clients (the official
// @googleapis/calendar and @googleapis/drive packages and google-auth-library, Apache-2.0; OpenClaw's gog asks for the
// restricted full-drive scope, Jev B 0.66). Every other account file sees only the AccountApis shape below.
// Scopes are sensitive, never restricted: calendar.events (events on the customer's calendars; enough for free
// slots), drive.file (only files the customer picked for Tallis or Tallis made) and gmail.send (gmail-send lane,
// decision 62: send only; it cannot read one mail, so reading mail stays a browser job).
// The refresh token lives in the cell only (cell/server/account-connect.mjs); an access token stays in memory.
import { calendar, type calendar_v3 } from "@googleapis/calendar";
import { drive, type drive_v3 } from "@googleapis/drive";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";

export const ACCOUNT_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/gmail.send",
  "openid",
  "email",
] as const;

export interface AccountApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  // Tests only: a fixture server instead of Google's hosts (the APIs, the token, auth and revoke endpoints).
  rootUrl?: string;
}

// What a send answers (users.messages.send): the new message's id, its thread and its labels (SENT once it went out).
export interface SentMessage { id: string | null; threadId: string | null; labelIds: string[] }

export interface AccountApis {
  calendar: calendar_v3.Calendar;
  drive: drive_v3.Drive;
  // gmail-send lane: one RFC 2822 message (base64url), sent once from the account's own address, never retried. One
  // call needs no mail client package: the auth library's own request (it refreshes the access token first).
  mail: { send(raw: string): Promise<SentMessage> };
  // Tests only: the fixture's address. An upload's URL is built from each call's own options, not the client's (the
  // client's rootUrl does not reach it), so a call with media passes this again.
  rootUrl?: string;
}

function oauth(app: AccountApp): OAuth2Client {
  const root = app.rootUrl;
  return new OAuth2Client({
    clientId: app.clientId,
    clientSecret: app.clientSecret,
    redirectUri: app.redirectUri,
    ...(root ? { endpoints: { oauth2TokenUrl: `${root}token`, oauth2AuthBaseUrl: `${root}auth`, oauth2RevokeUrl: `${root}revoke`, tokenInfoUrl: `${root}tokeninfo` } } : {}),
  });
}

// The APIs for one refresh token. The client refreshes the access token itself when it runs out.
export function accountApis(app: AccountApp, refreshToken: string): AccountApis {
  const auth = oauth(app);
  auth.setCredentials({ refresh_token: refreshToken });
  const root = app.rootUrl ? { rootUrl: app.rootUrl } : {};
  return {
    calendar: calendar({ version: "v3", auth, ...root }),
    drive: drive({ version: "v3", auth, ...root }),
    mail: {
      async send(raw: string): Promise<SentMessage> {
        const out = await auth.request<{ id?: unknown; threadId?: unknown; labelIds?: unknown }>({
          url: `${app.rootUrl ?? "https://gmail.googleapis.com/"}gmail/v1/users/me/messages/send`,
          method: "POST", data: { raw }, retry: false,
        });
        const d = out.data ?? {};
        const str = (v: unknown) => (typeof v === "string" && v ? v : null);
        return { id: str(d.id), threadId: str(d.threadId), labelIds: Array.isArray(d.labelIds) ? d.labelIds.filter((l): l is string => typeof l === "string") : [] };
      },
    },
    ...root,
  };
}

// The one-tap start: Google's consent page for these scopes, with PKCE and the cell's signed state.
export async function accountAuthUrl(app: AccountApp, state: string): Promise<{ url: string; verifier: string }> {
  const auth = oauth(app);
  const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync();
  const url = auth.generateAuthUrl({
    scope: [...ACCOUNT_SCOPES],
    access_type: "offline",
    prompt: "consent",             // a refresh token every time, also on a second connect
    include_granted_scopes: false,
    state,
    code_challenge: codeChallenge!,
    code_challenge_method: CodeChallengeMethod.S256,
  });
  return { url, verifier: codeVerifier };
}

export interface AccountGrant { refreshToken: string; scopes: string[]; email: string | null }

// The code from the redirect, exchanged in the cell. The account's email comes from the ID token Google signed
// for this client (verified here), never from the page.
export async function accountExchange(app: AccountApp, code: string, verifier: string): Promise<AccountGrant> {
  const auth = oauth(app);
  const { tokens } = await auth.getToken({ code, codeVerifier: verifier });
  if (!tokens.refresh_token) throw new Error("no refresh token in the answer");
  const scopes = (tokens.scope ?? "").split(/\s+/).filter(Boolean);
  let email: string | null = null;
  if (tokens.id_token && !app.rootUrl) {
    const ticket = await auth.verifyIdToken({ idToken: tokens.id_token, audience: app.clientId });
    email = ticket.getPayload()?.email ?? null;
  } else if (tokens.id_token) {
    // Fixture tokens are not signed; the fixture's payload is read as is (tests only).
    try { email = JSON.parse(Buffer.from(tokens.id_token.split(".")[1] ?? "", "base64url").toString("utf8")).email ?? null; } catch { email = null; }
  }
  return { refreshToken: tokens.refresh_token, scopes, email };
}

// Disconnect: the grant is revoked at Google (best effort; the cell deletes its copy either way).
export async function accountRevoke(app: AccountApp, refreshToken: string): Promise<boolean> {
  try { await oauth(app).revokeToken(refreshToken); return true; } catch { return false; }
}
