/**
 * Types aligned with the public Agreements API OpenAPI contract.
 * Agreement JSON follows `@shodai-network/agreements-protocol-evm` `AgreementJson` at runtime.
 */

/**
 * An EIP-712 permit signature as the V1.1 contracts and the Agreements API take it:
 * opaque bytes in one hex string. A wallet signature is 65 bytes; a smart-account
 * (ERC-1271) signature may be any length.
 */
export type PermitSignature = `0x${string}`;

export type DirectParticipantRecord = {
  variableKey: string;
  walletAddress: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  /** See {@link ParticipantRecord.walletBinding}. Display-only provenance. */
  walletBinding?: 'verified_via_auth' | 'verified_via_siwe' | 'partner_asserted';
};

export type AgreementRecord = {
  id: string;
  address?: string;
  chainId: number;
  status: 'Draft' | 'Deployed';
  operationId?: string;
  operationLifecycle?:
    | 'intent_recorded'
    | 'transaction_ready'
    | 'confirmed'
    | 'completed'
    | 'failed';
  transactionHash?: string;
  pendingOperation?: AgreementPendingOperation;
  /**
   * Present while the record is an agreement draft or its deployment has
   * not become final. A record with status Draft and no pendingOperation is
   * still being drafted: reading it needs the drafts read scope.
   */
  draft?: AgreementDraftStage;
  lastInputId?: string;
  lastInputAt?: string;
  json?: Record<string, unknown>;
  state?: string;
  variables?: Record<string, unknown>;
  updatedAt: string;
  createdAt: string;
  displayName: string;
  owner?: string;
  docUri?: string;
  documentId?: string;
  contributors?: string[];
  participants?: ParticipantRecord[];
  observers?: string[];
  onChain?: Record<string, unknown>;
};

export type AgreementSummary = {
  id: string;
  address?: string;
  chainId: number;
  status: 'Draft' | 'Deployed';
  pendingOperation?: AgreementPendingOperation;
  /**
   * Present while the record is an agreement draft or its deployment has
   * not become final. A record with status Draft and no pendingOperation is
   * still being drafted: reading it needs the drafts read scope.
   */
  draft?: AgreementDraftStage;
  lastInputId?: string;
  lastInputAt?: string;
  state?: string;
  templateId?: string;
  updatedAt: string;
  createdAt: string;
  displayName: string;
  owner?: string;
  docUri?: string;
  documentId?: string;
};

export type ParticipantRecord = {
  variableKey: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  walletAddress?: string;
  /**
   * Provenance of the wallet binding, for display only — access is decided by
   * verified wallet ownership on the account, not by this value.
   * - verified_via_auth: resolved from the participant's identity
   * - verified_via_siwe: control proven with a SIWE (EIP-4361) signature
   * - partner_asserted: asserted directly by an API caller
   */
  walletBinding?: 'verified_via_auth' | 'verified_via_siwe' | 'partner_asserted';
};

export type HealthResponse = {
  status: string;
  service: string;
  timestamp: string;
};

export type ApiResponse<T> = {
  data: T;
  meta: {
    apiVersion: string;
    requestId: string;
  };
};

export type PageInfo = {
  limit: number;
  nextCursor: string | null;
  totalCount?: number;
};

export type ListResponse<T> = ApiResponse<T[]> & {
  pageInfo: PageInfo;
};

export type ErrorResponse = {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
};

export type DateFilter = {
  gt?: string;
  gte?: string;
  lt?: string;
  lte?: string;
};

export type SortDirection = 'asc' | 'desc';
export type AgreementListSortField = 'createdAt' | 'updatedAt' | 'displayName';
export type AgreementInputListSortField = 'createdAt' | 'updatedAt';
export type SortFilter<TField extends string> = {
  [Field in TField]: { [Key in Field]: SortDirection } & Partial<Record<Exclude<TField, Field>, never>>;
}[TField];

export type AgreementListParams = {
  chainId?: number;
  state?: string;
  createdAt?: DateFilter;
  updatedAt?: DateFilter;
  sort?: SortFilter<AgreementListSortField>;
  limit?: number;
  cursor?: string;
};

export type AgreementInputListParams = {
  userId?: string;
  inputId?: string;
  status?: 'PENDING' | 'FINALIZED' | 'FAILED';
  createdAt?: DateFilter;
  updatedAt?: DateFilter;
  sort?: SortFilter<AgreementInputListSortField>;
  limit?: number;
  cursor?: string;
};

export type ValidateDirectAgreementRequest = {
  agreement: Record<string, unknown>;
  chainId?: number;
  initValues?: Record<string, unknown>;
  participants?: DirectParticipantRecord[];
  observers?: string[];
};

export type ValidateDirectAgreementResponse = {
  templateId: string | null;
  participantVariableKeys: string[];
  participants: DirectParticipantRecord[];
  observers: string[];
  variables: Record<string, unknown>;
  contributors: string[];
  warnings: string[];
};

export type ValidateDirectAgreementTemplateResponse = {
  templateId: string | null;
  participantVariableKeys: string[];
  inputIds: string[];
  stateIds: string[];
  warnings: string[];
};

export type DirectDeployAgreementWithPermitRequest = {
  agreement: Record<string, unknown>;
  displayName: string;
  notificationTemplate?: NotificationTemplate;
  chainId?: number;
  docUri?: string;
  documentId?: string;
  initValues?: Record<string, unknown>;
  participants?: DirectParticipantRecord[];
  observers?: string[];
  signer: string;
  deadline: number;
  signature: PermitSignature;
};

export type NotificationTemplate = {
  metadata?: {
    id?: string;
    agreementTemplateId?: string;
    version?: string;
    name?: string;
    description?: string;
  };
  rules: NotificationRule[];
};

export type NotificationRule = {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
  trigger:
    | {
        type: 'onTransition';
        from?: string[];
        to?: string[];
        inputs?: string[];
      }
    | {
        type: 'temporal';
        states: string[];
        condition: Record<string, unknown>;
        checkInterval?: Record<string, unknown>;
        fireOnce?: boolean;
      };
  recipients: string[];
  notification: {
    channel?: 'email' | 'external_webhook';
    subject: string;
    title?: string;
    body: string;
    ctaLabel?: string;
    attachmentStrategy?: NotificationAttachmentStrategy;
  };
  constraints?: Record<string, unknown>;
};

export type NotificationAttachmentStrategy = {
  type: 'customerInvoicePdf';
  variant: string;
};

/**
 * Unresolved (or terminally failed) deployment operation carried on an
 * agreement record. Deliberately the same field shape as the on-chain
 * operation data on AgreementInputRecord (submissionId, operationLifecycle,
 * txHash, blockNumber, error), so both map onto a future generic operations
 * resource without translation. Present while a permit deployment is in
 * flight or after terminal failure; cleared when the record is promoted to
 * Deployed. Poll the agreement to follow a pending deployment instead of
 * re-submitting the permit.
 */
export type AgreementPendingOperation = {
  kind: 'deployment';
  submissionId: string;
  operationLifecycle:
    | 'intent_recorded'
    | 'transaction_ready'
    | 'confirmed'
    | 'completed'
    | 'failed';
  txHash?: string;
  blockNumber?: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type AgreementStateResponse = {
  status: 'Draft' | 'Deployed';
  state: string | null;
  /**
   * Confirmations an input needs before it is treated as settled and the state
   * advances. Combine with an input's `blockNumber` and the chain head to show
   * progress while that input is `PENDING`.
   */
  requiredConfirmations?: number;
};

export type AgreementDocumentResponse = {
  documentId: string;
  docUri?: string;
  agreementId: string;
  agreementAddress?: string;
  chainId: number;
  displayName: string;
  contentType: string;
  content: string;
  docHash?: string;
  updatedAt?: string;
};

export type AgreementInputRecord = {
  submissionId?: string;
  /** The wallet that signed the input (lowercase); absent when its transaction doesn't name one signer. */
  signer?: string;
  agreementId: string;
  agreementAddress: string;
  chainId: number;
  inputId: string;
  userId?: string;
  blockNumber?: number;
  payload: string;
  values: Record<string, unknown>;
  txHash: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  status: 'PENDING' | 'FINALIZED' | 'FAILED';
};

export type ProcessInputRequest = {
  inputId: string;
  values: Record<string, unknown>;
  signer: string;
  deadline: number;
  signature: PermitSignature;
};

export type WebhookEventType =
  | 'agreement.transitioned'
  | 'agreement.notification.triggered'
  | 'webhook.test';

export type WebhookSubscriptionEventType = Extract<
  WebhookEventType,
  'agreement.transitioned' | 'agreement.notification.triggered'
>;

export type WebhookSubscriptionStatus = 'active' | 'disabled';

export type WebhookFilters = {
  agreementIds?: string[];
  templateIds?: string[];
  inputIds?: string[];
  fromStates?: string[];
  toStates?: string[];
  ruleIds?: string[];
};

export type WebhookSubscription = {
  id: string;
  principalId: string;
  createdByApiKeyId: string | null;
  url: string;
  status: WebhookSubscriptionStatus;
  eventTypes: WebhookSubscriptionEventType[];
  filters: WebhookFilters | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateWebhookRequest = {
  url: string;
  eventTypes?: WebhookSubscriptionEventType[];
  filters?: WebhookFilters;
};

export type CreateWebhookResponse = WebhookSubscription & {
  secret: string;
};

export type UpdateWebhookRequest = {
  url?: string;
  eventTypes?: WebhookSubscriptionEventType[];
  filters?: WebhookFilters;
  status?: WebhookSubscriptionStatus;
};

export type WebhookTestResponse = {
  ok: boolean;
  deliveryId: string;
  status: 'pending' | 'succeeded' | 'failed' | 'retry_pending';
  responseStatus?: number;
  error?: string;
};

export type AgreementsApiEnvironment = 'testnet' | 'production';

/**
 * Supplies an OAuth access token for `Authorization: Bearer` auth. Called
 * before every request; implementations should cache and refresh internally
 * (see `OauthClientCredentials` in the `/oauth` subpath export for a
 * Node-only implementation of the client-credentials grant).
 */
export type BearerTokenProvider = () => string | Promise<string>;

type ApiClientSharedConfig = {
  /** API key for the API principal; sent as the canonical `X-API-Key` header. */
  apiKey?: string;
  /**
   * OAuth bearer-token source; sent as `Authorization: Bearer <token>`.
   * Mutually exclusive with `apiKey`.
   */
  tokenProvider?: BearerTokenProvider;
  /** Optional header factory (e.g. telemetry). Merged after defaults. */
  headers?: Record<string, string> | (() => Record<string, string> | undefined);
  /** Override `fetch` (defaults to global `fetch`). */
  fetch?: typeof fetch;
};

export type ApiClientConfig =
  | (ApiClientSharedConfig & {
      /** Named Shodai environment used to resolve the gateway host automatically. */
      environment: AgreementsApiEnvironment;
      /**
       * Optional gateway origin override (no trailing slash), e.g. `https://internal-gateway.example.com`.
       * When provided, this wins over the environment host mapping.
       */
      baseUrl?: string;
    })
  | (ApiClientSharedConfig & {
      /**
       * Explicit gateway origin override (no trailing slash), e.g. `https://api.shodai.network`.
       * Prefer `environment` for standard Shodai hosts.
       */
      baseUrl: string;
      environment?: AgreementsApiEnvironment;
    });

// ---------------------------------------------------------------------------
// Drafts: templates of the account's own, agreement drafts and input drafts.
// Reading and checking need drafts.read; creating, editing and deleting need
// drafts.write; preparing, deploying and submitting need agreements.write.
// ---------------------------------------------------------------------------

/** An agreement's notifications section: its email and webhook rules. */
export type NotificationsSection = {
  metadata?: Record<string, unknown>;
  rules: unknown[];
};

/** A template: a shared one the account has access to, or one of its own. */
export type DraftTemplate = {
  templateId: string;
  shared: boolean;
  agreement: Record<string, unknown>;
  notifications?: NotificationsSection;
  createdAt?: string;
  updatedAt?: string;
};

/** What a check found. Missing values are listed for a draft but are not problems. */
export type DraftCheckResult = {
  ok: boolean;
  problems: string[];
  warnings: string[];
  missing?: string[];
  /**
   * For an agreement with private contents: the values that stay readable on
   * chain all the same, and why. Not problems. Absent when there are none.
   */
  readableOnChain?: ReadableOnChainValue[];
};

/** A value of a private agreement that anyone can read on chain. */
export type ReadableOnChainValue = {
  /** Where the value is given: at deployment, or in the named input. */
  source: string;
  fieldName: string;
  /** The field's type in the agreement JSON. */
  type: string;
  reason: string;
};

export type TemplateWriteRequest = {
  agreement: Record<string, unknown>;
  notifications?: NotificationsSection;
};

export type TemplateWriteResponse = {
  template: DraftTemplate;
  check: DraftCheckResult;
};

/** Check a template given by ID, or agreement JSON with its notifications section. */
export type CheckTemplateRequest =
  | { templateId: string }
  | { agreement: Record<string, unknown>; notifications?: NotificationsSection };

/** A participant slot filled by email (the wallet set up for that email signs) or by wallet. */
export type DraftParticipant = {
  variableKey: string;
  email?: string;
  walletAddress?: string;
  firstName?: string;
  lastName?: string;
};

export type DraftStatus = 'draft' | 'pending' | 'failed';

export type DraftFailure = { revision: number; message: string; at: string };

/**
 * An agreement draft: the agreement's own record at its draft stage, under
 * the ID the agreement keeps once deployed.
 */
export type AgreementDraft = {
  /** The agreement's ID, before and after it is deployed. */
  id: string;
  displayName: string;
  chainId?: number;
  templateId?: string;
  agreement: Record<string, unknown>;
  notifications?: NotificationsSection;
  values: Record<string, unknown>;
  participants: DraftParticipant[];
  observers: string[];
  /** Each edit names the revision it was read at and is refused if the draft has changed since. */
  revision: number;
  status: DraftStatus;
  /**
   * Whether the participants and observers the draft names may read it.
   * false keeps it to the account that owns it; only the owner edits,
   * prepares or deploys it either way.
   */
  shared?: boolean;
  failure?: DraftFailure;
  createdAt: string;
  updatedAt: string;
};

/** The draft stage of an agreement record, as the agreement routes give it. */
export type AgreementDraftStage = { revision: number; status: DraftStatus; shared?: boolean };

/** A draft from a template by ID, or from agreement JSON with its notifications section. */
export type CreateAgreementDraftRequest = {
  templateId?: string;
  agreement?: Record<string, unknown>;
  notifications?: NotificationsSection;
  displayName?: string;
  chainId?: number;
  values?: Record<string, unknown>;
  participants?: DraftParticipant[];
  observers?: string[];
  /** Share the draft with the people it names. Defaults to false. */
  shared?: boolean;
};

/** An edit at the revision the draft was read at. A value set to null is cleared. */
export type EditAgreementDraftRequest = {
  revision: number;
  displayName?: string;
  chainId?: number;
  values?: Record<string, unknown>;
  participants?: DraftParticipant[];
  observers?: string[];
  agreement?: Record<string, unknown>;
  /** null removes the section. */
  notifications?: NotificationsSection | null;
  /** Share the draft with the people it names, or stop sharing it. */
  shared?: boolean;
};

export type InputDraft = {
  id: string;
  agreementId: string;
  inputId: string;
  values: Record<string, unknown>;
  revision: number;
  status: DraftStatus;
  /** Whether the agreement's current state accepts the input. */
  applies: boolean;
  /**
   * Set when the agreement accepted an input after the draft's revision was
   * made, while its state accepts the draft's input: it left that state and
   * came back, or accepted another input without leaving. The draft's
   * values were written before that, so the revision it names has to be
   * reviewed again before signing.
   */
  appliesAgain?: { revision: number; state: string; at: string };
  acceptingStates: string[];
  finalStates: string[];
  failure?: DraftFailure;
  createdAt: string;
  updatedAt: string;
};

export type CreateInputDraftRequest = {
  agreementId: string;
  inputId: string;
  values?: Record<string, unknown>;
};

export type EditInputDraftRequest = {
  revision: number;
  values: Record<string, unknown>;
};

/** One change to a draft: the revision it made, the client that made it and the fields it changed. */
export type DraftChange = {
  id: string;
  draftId: string;
  draftKind: 'agreement' | 'input';
  revision: number;
  clientId: string;
  fields: string[];
  at: string;
};

/** The draft's page in the app, which the person opens to review and sign. */
export type DraftDeepLink = { url: string };

/** Preparation of a draft for signing, at the revision the person reviewed. */
export type PrepareDraftRequest = {
  revision: number;
  /**
   * The wallet that signs. With an API key it can be any wallet, and that
   * wallet's signature is the authorization. With a connected app's access
   * token it must be one of the person's wallets.
   */
  signer: string;
  /** Unix seconds. */
  deadline: number;
};

/**
 * The EIP-712 payload the signer's wallet signs, for the revision prepared.
 *
 * For an agreement with private contents the payload carries fingerprints,
 * not the readable values. `privateValues` gives the salt each fingerprint
 * was made with, so the signer's side can check the payload before signing:
 * a fingerprint is keccak256(abi.encode(bytes32 salt, string value)). A salt
 * opens its fingerprint to anyone who can guess the value, so keep the salts
 * as private as the values.
 */
export type PreparedDraft = {
  revision: number;
  typedData: {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    primaryType: string;
    message: Record<string, unknown>;
  };
  /** One entry per text value that went on chain as a fingerprint; empty when none did. */
  privateValues?: PreparedPrivateValue[];
  /** The salt the agreement's state, input and field IDs are derived with, when its contents are private. */
  idSalt?: `0x${string}`;
  /** A deployment only: the values as they go on chain, fingerprints and participant wallets included. */
  initValues?: Record<string, unknown>;
};

/** The salt behind one fingerprint of a prepared payload. */
export type PreparedPrivateValue = {
  fieldName: string;
  fingerprint: `0x${string}`;
  salt: `0x${string}`;
};

/**
 * The readable values of an agreement with private contents that are on
 * chain as fingerprints, each with its salt, for checking against the chain
 * without the service.
 */
export type AgreementPrivateValues = {
  agreementId: string;
  privateContents: boolean;
  idSalt?: `0x${string}`;
  values: Array<{
    /** Where the value was given: at deployment, or in the named input. */
    source: string;
    fieldName: string;
    value: string;
    salt: `0x${string}`;
    fingerprint: `0x${string}`;
  }>;
};

/** The signature over what preparation returned, for the revision prepared. */
export type SignedDraftRequest = {
  revision: number;
  signature: PermitSignature;
};

/** The deployment or input a draft started, as it stands when the call returns. */
export type DraftSubmission = {
  /** The operation's ID: the agreement's ID for a deployment, the input's submission ID for an input. */
  id: string;
  draftId: string;
  draftKind: 'agreement' | 'input';
  agreementId: string;
  inputId?: string;
  revision: number;
  signer: string;
  status: 'pending' | 'final' | 'failed';
  operationId?: string;
  txHash?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type DeployDraftResponse = {
  submission: DraftSubmission;
  agreement: AgreementRecord;
};

export type SubmitInputDraftResponse = {
  submission: DraftSubmission;
  input: AgreementInputRecord;
};

export type DraftDeleteResponse = { deleted: true };
