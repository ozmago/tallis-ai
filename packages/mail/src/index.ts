// @tallis/mail: the agent's own address, first slice (decision 9, lanes/email.md).
export { authenticateMail, headerFields, normalizeAddress, sesSpf, stripForgedSesResults, type AuthVerdict, type Resolver } from "./auth.ts";
export {
  certainlyNotSent, readMailCredential, S3MailBucket, SesMailSender,
  type MailBucket, type MailCredential, type MailCredentialSource, type MailObject, type MailSender, type SendRawInput,
} from "./aws.ts";
export {
  NoMailYet, REFRESH_BEFORE_MS, VendedMailCredentials, type MailCredentialsSource,
} from "./vended.ts";
export { FakeMailBucket, FakeMailSender, policyAllows, type FakePolicy, type FakeSendMode, type FakeSesIam } from "./fakes.ts";
export { CODE_MASK, SIGNIN_LINK_MASK, isSignInLink, looksLikeSignIn, maskCodes, maskForAgent, maskForEvent } from "./mask.ts";
export { GMAIL_FORWARDING_SENDER, MAX_AGE_MS, checkProof, instructionFailure, processMail, type MailSettings, type Processed } from "./process.ts";
export {
  MAX_ALLOWED, MAX_PENDING, MailSettingsStore, PHRASE_MASK, PHRASE_TTL_MS, SettingsError, addressKey, containsPhrase, hashPhrase,
  isTallisAddress, maskPhrases, newPhrase, type PendingProof,
} from "./settings.ts";
export { HttpMailProvisioner, PROVISION_SECRET, checkProvisionerUrl, readProvisionCredential } from "./provision.ts";
export { MAX_MESSAGE_BYTES, MAX_PER_HOUR, MailPoller, SES_SETUP_OBJECT, type PollerOptions, type TickResult } from "./poller.ts";
export {
  MAX_NOTICES_PER_DAY, MailNoticer, NOTICE_KINDS, NOTICE_KIND_GAP_MS, NOTICE_RETENTION_MS, NoticeStore, noticeLink, noticeText,
  type NoticeKind, type NoticeOutcome, type NoticeRecord, type NoticeState,
} from "./notice.ts";
export { MAX_REPLIES_PER_DAY, MailReplier, errorCodeOf, newMessageId, type ReplyOutcome } from "./reply.ts";
export { MailStore, RAW_RETENTION_DAYS, mailIdFor, normalizeMessageId, type InstructionPart, type MailRecord, type SentRecord } from "./store.ts";
export { htmlToText, splitOwnWords } from "./text.ts";
export { wrapExternalContent } from "./openclaw/external-content.ts";
export { MAX_ATTACHMENT_BYTES, MAX_MAIL_ATTACHMENTS, attachmentBytes, ownAttachments, type AttachmentRef } from "./attachments.ts";
export { isForward } from "./text.ts";
