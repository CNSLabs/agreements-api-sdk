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

export type WalletSubscriptionSetup = {
  record: {
    id: string;
    planId: string;
    subscriber: string;
    payer: string;
    merchant: string;
    adapter: string;
    agreement: string;
    manager: string;
    enforcer: string;
    status: 'pending' | 'active';
  };
  permission: { startTime: number; expiry: number };
};

export type WalletSubscriptionStatus = {
  subscription: (Pick<WalletSubscriptionSetup['record'], 'id' | 'subscriber' | 'payer' | 'merchant' | 'adapter' | 'agreement'> & {
    setupStage: 'requested' | 'payer' | 'adapter' | 'agreement';
  }) | null;
  renewalEnabled: boolean | null;
  accessPaid: boolean | null;
  paidThrough: string | null;
  payerBalance?: string | null;
  latestCollection: { status: string; transactionHash?: string; paidThrough?: string; error?: string } | null;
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

export type SubscriptionPlan = {
  id: string;
  network: string;
  asset: string;
  recipient: string;
  amount: string;
  periodSeconds: number;
  acceptingNewSubscriptions: boolean;
  createdAt: string;
};

export type CreateSubscriptionPlanRequest = Omit<SubscriptionPlan, 'id' | 'createdAt'>;
export type UpdateSubscriptionPlanRequest = Pick<SubscriptionPlan, 'acceptingNewSubscriptions'>;
export type Subscription = {
  id: string;
  planId: string;
  subscriberWallet: string;
  currentPeriod: { startsAt: string; endsAt: string } | null;
  renewalEnabled: boolean | null;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type SubscriptionListParams = {
  subscriberWallet: string;
  currentPeriodEndsAfter?: string;
  reusableSetup?: true;
  limit?: number;
  cursor?: string;
};
export type CreateSubscriptionRequest = { planId: string; subscriberWallet: string };
export type SubscriptionSetupRecord = {
  id: string; planId: string; subscriber: string; payer: string; merchant: string;
  agreement: string; adapter: string; manager: string; enforcer: string;
};
export type SubscriptionSetup = {
  record: SubscriptionSetupRecord;
  permission: { startTime: number; expiry: number };
};
export type SubscriptionSetupDetails = { record: SubscriptionSetupRecord | null };
export type SubscriptionSetupResult = { status: 200 | 201; data: SubscriptionSetup };
export type SubscriptionPayment = {
  id: string;
  subscriptionId: string;
  kind: 'initial' | 'renewal';
  status: 'pending' | 'succeeded' | 'failed';
  attemptedAt: string;
  resolvedAt: string | null;
  amount: string;
  asset: string;
  recipient: string;
  coveredPeriod: { startsAt: string; endsAt: string } | null;
  transactionHash: string | null;
  failureReason: string | null;
};
export type CreateSubscriptionPaymentRequest = {
  subscriberWallet: string;
  resourceUrl: string;
  payment: {
    x402Version: number;
    resource?: { url: string; description?: string; mimeType?: string };
    accepted: { scheme: string; network: string; asset: string; amount: string; payTo: string; maxTimeoutSeconds?: number; extra?: Record<string, unknown> };
    payload: Record<string, unknown>;
    extensions?: Record<string, unknown>;
  };
};
export type SubscriptionPaymentListParams = { limit?: number; cursor?: string };
export type SubscriptionPaymentResult = { status: 200 | 201; data: SubscriptionPayment };
export type SubscriptionPlanListParams = {
  acceptingNewSubscriptions?: boolean;
  limit?: number;
  cursor?: string;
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
