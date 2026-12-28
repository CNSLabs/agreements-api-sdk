import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  AgreementsApiError,
  PreparedPayloadMismatchError,
  assertPreparedDeploymentMatches,
  assertPreparedInputMatches,
  type PrepareDraftRequest,
  type PreparedDraft,
  type AgreementListParams,
  type AgreementInputListParams,
  type ApiClient,
  type AgreementsApiEnvironment,
  type SortFilter,
  type AgreementListSortField,
} from '@shodai-network/agreements-api-client';

import { getToolDefinition } from './manifest.js';

/** Resolves the API client for the selected environment (per-request in HTTP mode, fixed in stdio mode). */
export type ClientResolver = (environment?: AgreementsApiEnvironment) => ApiClient;

export type ToolEnvironmentMode = 'required' | 'fixed';

export type ToolRegistrationOptions = {
  environmentMode: ToolEnvironmentMode;
};

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function jsonResult(value: unknown): ToolResult {
  // BigInt-safe: EIP-712 typed-data payloads contain bigint nonces/deadlines.
  const text = JSON.stringify(
    value,
    (_key, candidate) => (typeof candidate === 'bigint' ? candidate.toString() : candidate),
    2,
  );
  return {
    content: [{ type: 'text', text }],
  };
}

function errorResult(error: unknown): ToolResult {
  let message: string;
  if (error instanceof AgreementsApiError) {
    const hint = apiErrorHint(error.status, error.message);
    message = `Agreements API error (HTTP ${error.status}): ${error.message}${hint ? `\n${hint}` : ''}`;
  } else {
    message = error instanceof Error ? error.message : String(error);
  }
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

/** A 403 about a scope or entitlement; any other 403 is the API refusing this account for another reason. */
function isScopeRefusal(message: string): boolean {
  return /\bscope\b|entitlement/i.test(message);
}

function apiErrorHint(status: number, message = ''): string | undefined {
  if (status === 403 && !isScopeRefusal(message)) {
    return 'The API refused this for the calling account, for the reason given above, not for a missing scope: for example a signer wallet the account does not hold, or an agreement or draft it may not read. Another scope will not change it.';
  }
  switch (status) {
    case 401:
      return 'The API key is missing, invalid, or belongs to a different environment than the selected tool environment. Use a testnet key with environment: "testnet" and a production key with environment: "production".';
    case 402:
      return 'The authenticated API principal has paid_required entitlement mode for the requested scope. Per-call x402 settlement is not implemented. Treat this as an entitlement/operator issue.';
    case 403:
      return 'The API principal lacks the entitlement for this scope. Agreement reads need agreements.read; drafts reads and checks need drafts.read; drafts changes need drafts.write; validation, deployment, submission and draft preparation need agreements.write; editing, preparing, deploying or submitting a draft returns its contents, so it needs drafts.read too. A person can grant a connected app another scope on its OAuth sessions page; without agreements.write, give the person the draft\'s deep link (get_draft_link) to review and sign.';
    case 409:
      return 'The draft has changed since the revision given, or its submission is pending. Read it again (get_draft or get_input_draft), decide with the person, and retry at its current revision.';
    case 429:
      return 'Rate limited. Back off and retry.';
    default:
      return undefined;
  }
}

async function run(handler: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return jsonResult(await handler());
  } catch (error) {
    return errorResult(error);
  }
}

/**
 * A payload prepared for signing is handed back only once it has been rebuilt
 * from the draft it was prepared from and found identical. A wallet shows a
 * private agreement's payload as hashes, so nothing else ties the signature
 * to the draft's values.
 */
type CheckedAgreementJson = Parameters<typeof assertPreparedInputMatches>[0]['agreement'];

/**
 * A payload is only for the revision asked for, the one the person reviewed.
 * The preparation and the draft agreeing with each other is not enough: both
 * may have moved on.
 */
function assertPreparedRevision(
  kind: string,
  requested: number,
  prepared: { revision: number },
  draft: { revision: number },
): void {
  if (prepared.revision !== requested || draft.revision !== requested) {
    throw staleSincePreparation(kind, draft.revision);
  }
}

function staleSincePreparation(kind: string, revision: number): Error {
  return new Error(
    `The ${kind} changed while it was being prepared; it is now at revision ${revision}. The payload was not returned. Read it again and prepare the revision the person reviewed.`,
  );
}

async function withoutMismatch<T>(prepared: T, check: () => void | Promise<void>): Promise<T> {
  try {
    await check();
  } catch (error) {
    if (error instanceof PreparedPayloadMismatchError) {
      throw new Error(
        `${error.message} The payload was not returned: do not ask for a signature. Read the draft again and tell the person what differed.`,
      );
    }
    throw error;
  }
  return prepared;
}

async function prepareCheckedDraft(
  client: ApiClient,
  draftId: string,
  request: PrepareDraftRequest,
): Promise<PreparedDraft> {
  const prepared = await client.prepareDraft(draftId, request);
  const draft = await client.getDraft(draftId);
  assertPreparedRevision('draft', request.revision, prepared, draft);
  const { chainId } = draft;
  if (chainId === undefined) {
    throw new Error("The draft's network could not be read, so the prepared deployment could not be checked. The payload was not returned.");
  }
  return withoutMismatch(prepared, () =>
    assertPreparedDeploymentMatches({
      agreement: draft.agreement as unknown as CheckedAgreementJson,
      chainId,
      values: draft.values,
      participants: draft.participants,
      signer: request.signer,
      deadline: request.deadline,
      prepared,
    }),
  );
}

async function prepareCheckedInputDraft(
  client: ApiClient,
  inputDraftId: string,
  request: PrepareDraftRequest,
): Promise<PreparedDraft> {
  const prepared = await client.prepareInputDraft(inputDraftId, request);
  const draft = await client.getInputDraft(inputDraftId);
  assertPreparedRevision('input draft', request.revision, prepared, draft);
  const agreement = await client.getAgreement(draft.agreementId);
  const { json, address } = agreement;
  if (!json || !address) {
    throw new Error(
      "The agreement's JSON or address could not be read, so the prepared input could not be checked. The payload was not returned.",
    );
  }
  return withoutMismatch(prepared, () =>
    assertPreparedInputMatches({
      agreement: json as unknown as CheckedAgreementJson,
      agreementAddress: address,
      chainId: agreement.chainId,
      inputId: draft.inputId,
      values: draft.values,
      signer: request.signer,
      deadline: request.deadline,
      prepared,
    }),
  );
}

const agreementIdSchema = z
  .string()
  .min(1)
  .describe('Agreement record ID, as returned by list_agreements (not the on-chain address).');

const documentIdSchema = z
  .string()
  .min(1)
  .describe('Hosted agreement document ID, as returned by list_agreements/get_agreement or prepare_deployment_typed_data.');

const agreementJsonSchema = z
  .record(z.unknown())
  .describe(
    'Complete authored agreement JSON document with metadata, variables, content, and execution sections. See the simple/complex example resources for the authoritative shape.',
  );

const participantSchema = z
  .object({
    variableKey: z
      .string()
      .describe('Key of the participant variable in the agreement JSON (a variable with subtype "participant").'),
    walletAddress: z.string().describe('EVM wallet address (0x...) for this participant.'),
    email: z.string().optional().describe('Optional contact email for this participant.'),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
  })
  .describe('Mapping of one participant variable to a wallet.');

const environmentSchema = z
  .enum(['testnet', 'production'])
  .describe('Agreements API environment for this tool call. API keys only work in the environment where they were created.');

export function environmentInputSchema(options: ToolRegistrationOptions): Record<string, z.ZodTypeAny> {
  return options.environmentMode === 'required' ? { environment: environmentSchema } : {};
}

export function resolveToolEnvironment(
  args: unknown,
  options: ToolRegistrationOptions,
): AgreementsApiEnvironment | undefined {
  if (options.environmentMode === 'fixed') {
    return undefined;
  }
  const environment =
    typeof args === 'object' && args !== null
      ? (args as { environment?: unknown }).environment
      : undefined;
  if (environment !== 'testnet' && environment !== 'production') {
    throw new Error('environment is required and must be either "testnet" or "production".');
  }
  return environment;
}

function buildSort(
  sortBy: AgreementListSortField | undefined,
  sortDirection: 'asc' | 'desc' | undefined,
): SortFilter<AgreementListSortField> | undefined {
  if (!sortBy) return undefined;
  return { [sortBy]: sortDirection ?? 'desc' } as unknown as SortFilter<AgreementListSortField>;
}

function buildDateFilter(after: string | undefined, before: string | undefined) {
  if (!after && !before) return undefined;
  return {
    ...(after ? { gte: after } : {}),
    ...(before ? { lte: before } : {}),
  };
}

/** Registers the read, validation and drafts tool surface defined in `AGREEMENTS_MCP_TOOLS`. */
export function registerReadTools(
  server: McpServer,
  getClient: ClientResolver,
  options: ToolRegistrationOptions,
): void {
  const listAgreements = getToolDefinition('list_agreements');
  server.registerTool(
    listAgreements.name,
    {
      title: listAgreements.title,
      description: listAgreements.description,
      annotations: listAgreements.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        chainId: z.number().int().optional().describe('Filter by EVM chain ID (e.g. 59141 for Linea Sepolia).'),
        state: z.string().optional().describe('Filter by current lifecycle state ID.'),
        createdAfter: z.string().optional().describe('ISO 8601 timestamp; only agreements created at or after this time.'),
        createdBefore: z.string().optional().describe('ISO 8601 timestamp; only agreements created at or before this time.'),
        updatedAfter: z.string().optional().describe('ISO 8601 timestamp; only agreements updated at or after this time.'),
        updatedBefore: z.string().optional().describe('ISO 8601 timestamp; only agreements updated at or before this time.'),
        sortBy: z.enum(['createdAt', 'updatedAt', 'displayName']).optional().describe('Sort field (single field only).'),
        sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction; defaults to desc.'),
        limit: z.number().int().min(1).max(100).optional().describe('Page size (max 100).'),
        cursor: z.string().optional().describe('Opaque pagination cursor from a previous response (pageInfo.nextCursor).'),
      },
    },
    async (args) =>
      run(() => {
        const environment = resolveToolEnvironment(args, options);
        const params: AgreementListParams = {
          chainId: args.chainId,
          state: args.state,
          createdAt: buildDateFilter(args.createdAfter, args.createdBefore),
          updatedAt: buildDateFilter(args.updatedAfter, args.updatedBefore),
          sort: buildSort(args.sortBy, args.sortDirection),
          limit: args.limit,
          cursor: args.cursor,
        };
        return getClient(environment).listAgreements(params);
      }),
  );

  const getAgreement = getToolDefinition('get_agreement');
  server.registerTool(
    getAgreement.name,
    {
      title: getAgreement.title,
      description: getAgreement.description,
      annotations: getAgreement.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        agreementId: agreementIdSchema,
      },
    },
    async (args) => run(() => getClient(resolveToolEnvironment(args, options)).getAgreement(args.agreementId)),
  );

  const getAgreementDocument = getToolDefinition('get_agreement_document');
  server.registerTool(
    getAgreementDocument.name,
    {
      title: getAgreementDocument.title,
      description: getAgreementDocument.description,
      annotations: getAgreementDocument.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        documentId: documentIdSchema,
      },
    },
    async (args) => run(() => getClient(resolveToolEnvironment(args, options)).getAgreementDocument(args.documentId)),
  );

  const getAgreementState = getToolDefinition('get_agreement_state');
  server.registerTool(
    getAgreementState.name,
    {
      title: getAgreementState.title,
      description: getAgreementState.description,
      annotations: getAgreementState.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        agreementId: agreementIdSchema,
      },
    },
    async (args) => run(() => getClient(resolveToolEnvironment(args, options)).getAgreementState(args.agreementId)),
  );

  const getInputHistory = getToolDefinition('get_input_history');
  server.registerTool(
    getInputHistory.name,
    {
      title: getInputHistory.title,
      description: getInputHistory.description,
      annotations: getInputHistory.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        agreementId: agreementIdSchema,
        inputId: z.string().optional().describe('Filter by input ID as defined in the agreement JSON (execution.inputs).'),
        status: z.enum(['PENDING', 'FINALIZED', 'FAILED']).optional().describe('Filter by submission status.'),
        limit: z.number().int().min(1).max(100).optional().describe('Page size (max 100).'),
        cursor: z.string().optional().describe('Opaque pagination cursor from a previous response (pageInfo.nextCursor).'),
      },
    },
    async (args) =>
      run(() => {
        const environment = resolveToolEnvironment(args, options);
        const params: AgreementInputListParams = {
          inputId: args.inputId,
          status: args.status,
          limit: args.limit,
          cursor: args.cursor,
        };
        return getClient(environment).listAgreementInputs(args.agreementId, params);
      }),
  );

  const validateAgreement = getToolDefinition('validate_agreement');
  server.registerTool(
    validateAgreement.name,
    {
      title: validateAgreement.title,
      description: validateAgreement.description,
      annotations: validateAgreement.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        agreement: agreementJsonSchema,
      },
    },
    async (args) => run(() => getClient(resolveToolEnvironment(args, options)).validateTemplate(args.agreement)),
  );

  const preflightDeployment = getToolDefinition('preflight_deployment');
  server.registerTool(
    preflightDeployment.name,
    {
      title: preflightDeployment.title,
      description: preflightDeployment.description,
      annotations: preflightDeployment.annotations,
      inputSchema: {
        ...environmentInputSchema(options),
        agreement: agreementJsonSchema,
        chainId: z.number().int().optional().describe('Target EVM chain ID for deployment.'),
        initValues: z
          .record(z.unknown())
          .optional()
          .describe('Deployment-time values for variables referenced by execution.initialize.data.'),
        participants: z.array(participantSchema).optional().describe('Wallet mappings for participant variables.'),
        observers: z.array(z.string()).optional().describe('Observer email addresses for the deployed agreement.'),
      },
    },
    async (args) =>
      run(() =>
        getClient(resolveToolEnvironment(args, options)).validateDeployment({
          agreement: args.agreement,
          chainId: args.chainId,
          initValues: args.initValues,
          participants: args.participants,
          observers: args.observers,
        }),
      ),
  );

  registerDraftTools(server, getClient, options);
}

const templateIdSchema = z.string().min(1).describe("Template ID: the agreement JSON's metadata.templateId.");
const draftIdSchema = z.string().min(1).describe('Agreement draft ID, as returned by create_draft or list_drafts.');
const inputDraftIdSchema = z.string().min(1).describe('Input draft ID, as returned by create_input_draft or list_input_drafts.');
const revisionSchema = z
  .number()
  .int()
  .min(1)
  .describe('The revision the draft was read at. Refused with HTTP 409 if the draft has changed since.');
const notificationsSchema = z
  .object({
    metadata: z.record(z.unknown()).optional(),
    rules: z.array(z.unknown()).describe('Email and webhook rules, each with a trigger, recipients and notification.'),
  })
  .describe("The agreement's notifications section.");
const draftParticipantSchema = z
  .object({
    variableKey: z.string().describe('Key of the participant variable in the agreement JSON.'),
    email: z
      .string()
      .optional()
      .describe('Name the participant by email: the wallet set up for that email is used when the draft is prepared.'),
    walletAddress: z.string().optional().describe('Or name them by EVM wallet address (0x...).'),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
  })
  .describe('One participant slot, named by email or by wallet.');
const valuesSchema = z
  .record(z.unknown())
  .describe('Values by variable or field name; merged into what the draft has, and null clears one.');
const signerSchema = z.string().describe("The wallet that signs: one of the person's own (0x...).");
const deadlineSchema = z.number().int().describe('Permit deadline, Unix seconds.');
const signatureSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]+$/)
  .describe('Hex signature over the typedData the preparation returned.');

/** Registers one tool from its manifest definition. */
function registerManifestTool<Shape extends Record<string, z.ZodTypeAny>>(
  server: McpServer,
  name: string,
  options: ToolRegistrationOptions,
  inputSchema: Shape,
  handler: (args: z.objectOutputType<Shape, z.ZodTypeAny>, client: ApiClient) => Promise<unknown>,
  getClient: ClientResolver,
): void {
  const definition = getToolDefinition(name);
  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      annotations: definition.annotations,
      inputSchema: { ...environmentInputSchema(options), ...inputSchema },
    },
    (async (args: z.objectOutputType<Shape, z.ZodTypeAny>) =>
      run(() => handler(args, getClient(resolveToolEnvironment(args, options))))) as never,
  );
}

/**
 * Registers the drafts tools: templates of the person's own, agreement drafts
 * and input drafts, each calling the API client method for its drafts route.
 */
export function registerDraftTools(
  server: McpServer,
  getClient: ClientResolver,
  options: ToolRegistrationOptions,
): void {
  const tool = <Shape extends Record<string, z.ZodTypeAny>>(
    name: string,
    inputSchema: Shape,
    handler: (args: z.objectOutputType<Shape, z.ZodTypeAny>, client: ApiClient) => Promise<unknown>,
  ) => registerManifestTool(server, name, options, inputSchema, handler, getClient);

  // Templates
  tool('list_templates', {}, (_args, client) => client.listTemplates());
  tool('get_template', { templateId: templateIdSchema }, (args, client) => client.getTemplate(args.templateId));
  tool(
    'create_template',
    { agreement: agreementJsonSchema, notifications: notificationsSchema.optional() },
    (args, client) => client.createTemplate({ agreement: args.agreement, notifications: args.notifications }),
  );
  tool(
    'update_template',
    { templateId: templateIdSchema, agreement: agreementJsonSchema, notifications: notificationsSchema.optional() },
    (args, client) =>
      client.updateTemplate(args.templateId, { agreement: args.agreement, notifications: args.notifications }),
  );
  tool('delete_template', { templateId: templateIdSchema }, (args, client) => client.deleteTemplate(args.templateId));

  // Agreement drafts
  tool(
    'create_draft',
    {
      templateId: templateIdSchema.optional().describe('Make the draft from this template; or give agreement instead.'),
      agreement: agreementJsonSchema.optional(),
      notifications: notificationsSchema.optional(),
      displayName: z.string().optional().describe("The draft's name."),
      chainId: z.number().int().optional().describe('Target EVM chain ID (e.g. 59141 for Linea Sepolia).'),
      values: z.record(z.unknown()).optional().describe('Starting values by variable name.'),
      participants: z.array(draftParticipantSchema).optional(),
      observers: z.array(z.string()).optional().describe('Observer email addresses.'),
    },
    (args, client) =>
      client.createDraft({
        templateId: args.templateId,
        agreement: args.agreement,
        notifications: args.notifications,
        displayName: args.displayName,
        chainId: args.chainId,
        values: args.values,
        participants: args.participants,
        observers: args.observers,
      }),
  );
  tool('list_drafts', {}, (_args, client) => client.listDrafts());
  tool('get_draft', { draftId: draftIdSchema }, (args, client) => client.getDraft(args.draftId));
  tool(
    'edit_draft',
    {
      draftId: draftIdSchema,
      revision: revisionSchema,
      displayName: z.string().optional(),
      chainId: z.number().int().optional(),
      values: valuesSchema.optional(),
      participants: z.array(draftParticipantSchema).optional().describe('Replaces the participants.'),
      observers: z.array(z.string()).optional().describe('Replaces the observers.'),
      agreement: agreementJsonSchema.optional().describe("Replaces the draft's agreement JSON."),
      notifications: notificationsSchema.nullable().optional().describe('Replaces the notifications section; null removes it.'),
    },
    (args, client) => {
      const { draftId, environment: _environment, ...changes } = args as typeof args & { environment?: unknown };
      return client.editDraft(draftId, changes);
    },
  );
  tool('delete_draft', { draftId: draftIdSchema }, (args, client) => client.deleteDraft(args.draftId));
  tool('list_draft_changes', { draftId: draftIdSchema }, (args, client) => client.listDraftChanges(args.draftId));

  // Checks
  tool(
    'check_template',
    {
      templateId: templateIdSchema.optional().describe('Check a template by ID; or give agreement instead.'),
      agreement: agreementJsonSchema.optional(),
      notifications: notificationsSchema.optional(),
    },
    (args, client) =>
      client.checkTemplate(
        args.templateId
          ? { templateId: args.templateId }
          : { agreement: args.agreement ?? {}, notifications: args.notifications },
      ),
  );
  tool('check_draft', { draftId: draftIdSchema }, (args, client) => client.checkDraft(args.draftId));

  // Deep link, preparation and deployment
  tool('get_draft_link', { draftId: draftIdSchema }, (args, client) => client.getDraftLink(args.draftId));
  tool(
    'prepare_draft',
    { draftId: draftIdSchema, revision: revisionSchema, signer: signerSchema, deadline: deadlineSchema },
    (args, client) =>
      prepareCheckedDraft(client, args.draftId, {
        revision: args.revision,
        signer: args.signer,
        deadline: args.deadline,
      }),
  );
  tool(
    'deploy_draft',
    { draftId: draftIdSchema, revision: revisionSchema, signature: signatureSchema },
    (args, client) =>
      client.deployDraft(args.draftId, { revision: args.revision, signature: args.signature as `0x${string}` }),
  );

  // Input drafts
  tool(
    'create_input_draft',
    {
      agreementId: agreementIdSchema,
      inputId: z.string().min(1).describe('Input ID as defined in the agreement JSON (execution.inputs).'),
      values: z.record(z.unknown()).optional().describe('Values by field name.'),
    },
    (args, client) => client.createInputDraft({ agreementId: args.agreementId, inputId: args.inputId, values: args.values }),
  );
  tool(
    'list_input_drafts',
    { agreementId: agreementIdSchema.optional().describe('Only the input drafts on this agreement.') },
    (args, client) => client.listInputDrafts(args.agreementId ? { agreementId: args.agreementId } : undefined),
  );
  tool('get_input_draft', { inputDraftId: inputDraftIdSchema }, (args, client) => client.getInputDraft(args.inputDraftId));
  tool(
    'edit_input_draft',
    { inputDraftId: inputDraftIdSchema, revision: revisionSchema, values: valuesSchema },
    (args, client) => client.editInputDraft(args.inputDraftId, { revision: args.revision, values: args.values }),
  );
  tool('delete_input_draft', { inputDraftId: inputDraftIdSchema }, (args, client) =>
    client.deleteInputDraft(args.inputDraftId),
  );
  tool('list_input_draft_changes', { inputDraftId: inputDraftIdSchema }, (args, client) =>
    client.listInputDraftChanges(args.inputDraftId),
  );
  tool('get_input_draft_link', { inputDraftId: inputDraftIdSchema }, (args, client) =>
    client.getInputDraftLink(args.inputDraftId),
  );
  tool(
    'prepare_input_draft',
    { inputDraftId: inputDraftIdSchema, revision: revisionSchema, signer: signerSchema, deadline: deadlineSchema },
    (args, client) =>
      prepareCheckedInputDraft(client, args.inputDraftId, {
        revision: args.revision,
        signer: args.signer,
        deadline: args.deadline,
      }),
  );
  tool(
    'submit_input_draft',
    { inputDraftId: inputDraftIdSchema, revision: revisionSchema, signature: signatureSchema },
    (args, client) =>
      client.submitInputDraft(args.inputDraftId, { revision: args.revision, signature: args.signature as `0x${string}` }),
  );
}

export { jsonResult, errorResult, run };
