/**
 * Static manifest of the MCP tool surface.
 *
 * Route-backed MCP tools are aligned with public Agreements API routes here.
 * Some registered tools perform additional preflight or typed-data preparation
 * outside this manifest.
 */

export type AgreementsMcpToolScope =
  | 'agreements.read'
  | 'agreements.write'
  | 'drafts.read'
  | 'drafts.write'
  | null;

export type AgreementsMcpToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type AgreementsMcpToolDefinition = {
  /** MCP tool name (verb-noun). */
  name: string;
  /** Human-readable title shown by MCP clients. */
  title: string;
  /** Tool description shown to agents. Seeded from the OpenAPI operation description. */
  description: string;
  /** HTTP method of the wrapped route. */
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Public route template under the gateway, e.g. `/v0/agreements/{id}/state`. */
  path: string;
  /** OpenAPI operationId of the wrapped route. */
  operationId: string;
  /** Gateway scope enforced for the wrapped route (null for unauthenticated routes). */
  scope: AgreementsMcpToolScope;
  annotations: AgreementsMcpToolAnnotations;
};

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} satisfies AgreementsMcpToolAnnotations;

const CHANGES_DRAFT = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} satisfies AgreementsMcpToolAnnotations;

const DELETES = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
} satisfies AgreementsMcpToolAnnotations;

const SIGNED_SUBMISSION = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} satisfies AgreementsMcpToolAnnotations;

/**
 * Tools for the drafts routes: templates of the person's own, agreement
 * drafts and input drafts. An agent prepares a draft and gives the person
 * its deep link, where they review and sign it in the app; preparing,
 * deploying and submitting it here need agreements write.
 */
const DRAFT_TOOLS: readonly AgreementsMcpToolDefinition[] = [
  // Templates
  {
    name: 'list_templates',
    title: 'List templates',
    description:
      "Lists the templates the person can make drafts from: the shared templates their account has access to, and their own (shared: false). Each has its agreement JSON and notifications section. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/templates',
    operationId: 'listTemplates',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_template',
    title: 'Get template',
    description: 'Returns one template by ID, with its agreement JSON, notifications section and privacy section. Requires the drafts.read scope.',
    method: 'GET',
    path: '/v0/templates/{templateId}',
    operationId: 'getTemplate',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'create_template',
    title: 'Create template',
    description:
      "Saves agreement JSON, with its notifications section, as a template of the person's own. Its ID is the agreement JSON's metadata.templateId and must not be a shared template's. Returns the template and what a check found. Requires the drafts.write scope.",
    method: 'POST',
    path: '/v0/templates',
    operationId: 'createTemplate',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'update_template',
    title: 'Update template',
    description:
      "Replaces a template of the person's own with new agreement JSON and notifications section; the templateId stays the same. Drafts already made from it keep their own copy. Requires the drafts.write scope.",
    method: 'PUT',
    path: '/v0/templates/{templateId}',
    operationId: 'updateTemplate',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'delete_template',
    title: 'Delete template',
    description: "Deletes a template of the person's own. Drafts made from it keep their own copy. Requires the drafts.write scope.",
    method: 'DELETE',
    path: '/v0/templates/{templateId}',
    operationId: 'deleteTemplate',
    scope: 'drafts.write',
    annotations: DELETES,
  },
  // Agreement drafts
  {
    name: 'create_draft',
    title: 'Create agreement draft',
    description:
      "Makes an agreement draft from a template (templateId) or from agreement JSON with its notifications section, with optional name, chain, starting values, participants (each by email or wallet) and observers. The draft is the person's; it starts at revision 1. Requires the drafts.write scope.",
    method: 'POST',
    path: '/v0/drafts',
    operationId: 'createDraft',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'list_drafts',
    title: 'List agreement drafts',
    description: "Lists the person's agreement drafts, each with its revision and status (draft, pending while its deployment is on its way, failed). Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/drafts',
    operationId: 'listDrafts',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_draft',
    title: 'Get agreement draft',
    description:
      'Returns one agreement draft: its agreement JSON, notifications section, values, participants, observers, revision and status, and its last deployment failure if any. Read it before editing: an edit names the revision it was read at. Requires the drafts.read scope.',
    method: 'GET',
    path: '/v0/drafts/{draftId}',
    operationId: 'getDraft',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'edit_draft',
    title: 'Edit agreement draft',
    description:
      'Changes an agreement draft at the revision it was read at: any of its name, chain, values (merged; null clears one), participants, observers, agreement JSON or notifications section. Refused with HTTP 409 if the draft has changed since that revision (read it again and decide), or while its deployment is pending. Returns the draft at its new revision. Requires the drafts.write and drafts.read scopes.',
    method: 'PATCH',
    path: '/v0/drafts/{draftId}',
    operationId: 'editDraft',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'delete_draft',
    title: 'Delete agreement draft',
    description: 'Deletes an agreement draft and its change history. Refused while its deployment is pending. Requires the drafts.write scope.',
    method: 'DELETE',
    path: '/v0/drafts/{draftId}',
    operationId: 'deleteDraft',
    scope: 'drafts.write',
    annotations: DELETES,
  },
  {
    name: 'list_draft_changes',
    title: 'List agreement draft changes',
    description: "Lists an agreement draft's changes: the revision each made, the app or person that made it, and the fields it changed. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/drafts/{draftId}/changes',
    operationId: 'listDraftChanges',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  // Checks
  {
    name: 'check_template',
    title: 'Check template',
    description:
      'Checks a template, by templateId or as agreement JSON with its notifications section, as deployment would: its structure, its notification rules (states, inputs, recipients and placeholders it can fill) and its privacy section. Changes nothing. Requires the drafts.read scope.',
    method: 'POST',
    path: '/v0/templates/check',
    operationId: 'checkTemplate',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'check_draft',
    title: 'Check agreement draft',
    description:
      'Checks an agreement draft as its deployment would, and lists the values still missing (missing values are not problems). Changes nothing. Requires the drafts.read scope.',
    method: 'POST',
    path: '/v0/drafts/{draftId}/check',
    operationId: 'checkDraft',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  // Deep link, preparation and deployment
  {
    name: 'get_draft_link',
    title: 'Get agreement draft link',
    description:
      "Returns the deep link to an agreement draft's page in the app, which opens only for the person who owns it. Give it to the person: they review the draft there and sign its deployment with their own wallet. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/drafts/{draftId}/link',
    operationId: 'getDraftLink',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'prepare_draft',
    title: 'Prepare agreement draft for signing',
    description:
      "Prepares an agreement draft's deployment for signing at the revision the person reviewed, for a signer wallet of theirs and a deadline. Returns the EIP-712 payload that wallet signs; then call deploy_draft with the signature at the same revision. Before the payload is returned, this server rebuilds it from the draft at that revision (its agreement JSON, values and participants) and returns an error in its place if it differs, so the payload matches the draft as get_draft shows it; this reads the draft and needs drafts.read. For an agreement with private contents the payload carries fingerprints, not readable values, and the result lists the salt behind each (privateValues): treat the salts as private as the values. Without agreements.write, give the person get_draft_link instead. Requires the agreements.write and drafts.read scopes.",
    method: 'POST',
    path: '/v0/drafts/{draftId}/prepare',
    operationId: 'prepareDraft',
    scope: 'agreements.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'deploy_draft',
    title: 'Deploy agreement draft',
    description:
      "Deploys an agreement draft with the signature over what prepare_draft returned, at the revision prepared. The draft is pending until the deployment is final; it then becomes the agreement, under the draft's ID. Requires the agreements.write and drafts.read scopes.",
    method: 'POST',
    path: '/v0/drafts/{draftId}/deploy',
    operationId: 'deployDraft',
    scope: 'agreements.write',
    annotations: SIGNED_SUBMISSION,
  },
  // Input drafts
  {
    name: 'create_input_draft',
    title: 'Create input draft',
    description:
      "Makes an input draft for one input of a deployed agreement the person can see, with optional values. Only one per input per person; refused if the agreement's current state doesn't accept the input. Requires the drafts.write scope.",
    method: 'POST',
    path: '/v0/input-drafts',
    operationId: 'createInputDraft',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'list_input_drafts',
    title: 'List input drafts',
    description:
      "Lists the person's input drafts, optionally for one agreement. Each says whether it applies: whether the agreement's current state accepts its input. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/input-drafts',
    operationId: 'listInputDrafts',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_input_draft',
    title: 'Get input draft',
    description: "Returns one input draft: its agreement and input, values, revision, status and whether it applies. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/input-drafts/{inputDraftId}',
    operationId: 'getInputDraft',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'edit_input_draft',
    title: 'Edit input draft',
    description:
      "Changes an input draft's values (merged; null clears one) at the revision it was read at. Refused with HTTP 409 if it has changed since, or while its submission is pending. Requires the drafts.write and drafts.read scopes.",
    method: 'PATCH',
    path: '/v0/input-drafts/{inputDraftId}',
    operationId: 'editInputDraft',
    scope: 'drafts.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'delete_input_draft',
    title: 'Delete input draft',
    description: 'Deletes an input draft and its change history. Refused while its submission is pending. Requires the drafts.write scope.',
    method: 'DELETE',
    path: '/v0/input-drafts/{inputDraftId}',
    operationId: 'deleteInputDraft',
    scope: 'drafts.write',
    annotations: DELETES,
  },
  {
    name: 'list_input_draft_changes',
    title: 'List input draft changes',
    description: "Lists an input draft's changes: the revision each made, the app or person that made it, and the fields it changed. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/input-drafts/{inputDraftId}/changes',
    operationId: 'listInputDraftChanges',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_input_draft_link',
    title: 'Get input draft link',
    description:
      "Returns the deep link to the agreement's page in the app with this input open and filled in, which opens only for the person who owns the draft. Give it to the person to review and sign. Requires the drafts.read scope.",
    method: 'GET',
    path: '/v0/input-drafts/{inputDraftId}/link',
    operationId: 'getInputDraftLink',
    scope: 'drafts.read',
    annotations: READ_ONLY,
  },
  {
    name: 'prepare_input_draft',
    title: 'Prepare input draft for signing',
    description:
      'Prepares an input draft for signing at the revision the person reviewed, while it applies, for a signer wallet of theirs and a deadline. Returns the EIP-712 payload that wallet signs; then call submit_input_draft. Before the payload is returned, this server rebuilds it from the input draft at that revision and the JSON of its agreement and returns an error in its place if it differs, so the payload matches the draft as get_input_draft shows it; this reads the draft and the agreement and needs drafts.read and agreements.read. For an agreement with private contents the payload carries fingerprints, not readable values, and the result lists the salt behind each (privateValues): treat the salts as private as the values. Requires the agreements.write, drafts.read and agreements.read scopes.',
    method: 'POST',
    path: '/v0/input-drafts/{inputDraftId}/prepare',
    operationId: 'prepareInputDraft',
    scope: 'agreements.write',
    annotations: CHANGES_DRAFT,
  },
  {
    name: 'submit_input_draft',
    title: 'Submit input draft',
    description:
      'Submits an input draft with the signature over what prepare_input_draft returned, at the revision prepared, while it applies. The draft is pending until the submission is final, and is then removed. Requires the agreements.write and drafts.read scopes.',
    method: 'POST',
    path: '/v0/input-drafts/{inputDraftId}/submit',
    operationId: 'submitInputDraft',
    scope: 'agreements.write',
    annotations: SIGNED_SUBMISSION,
  },
];

export const AGREEMENTS_MCP_TOOLS: readonly AgreementsMcpToolDefinition[] = [
  {
    name: 'list_agreements',
    title: 'List agreements',
    description:
      'Lists agreement summaries visible to the current API key. Supports pagination (cursor + limit), filtering by chain and state, and sorting. Returns summaries only; use get_agreement for the full record.',
    method: 'GET',
    path: '/v0/agreements',
    operationId: 'listAgreements',
    scope: 'agreements.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_agreement',
    title: 'Get agreement',
    description:
      'Returns a single agreement record, including the full authored agreement JSON and hosted record context (participants, observers, owner, deployment address).',
    method: 'GET',
    path: '/v0/agreements/{id}',
    operationId: 'getAgreement',
    scope: 'agreements.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_agreement_document',
    title: 'Get agreement document',
    description:
      'Returns the rendered hosted prose document for an agreement by documentId, including content type, display name, chain, docUri, and agreement record references. Use documentId from list_agreements/get_agreement or from prepare_deployment_typed_data.',
    method: 'GET',
    path: '/v0/agreements/documents/{documentId}',
    operationId: 'getAgreementDocument',
    scope: 'agreements.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_agreement_state',
    title: 'Get agreement state',
    description:
      'Returns the current state of an agreement. For deployed agreements, interpret the state against the states defined in the authored agreement lifecycle (execution.states). Use this to poll for transitions after submitting an input.',
    method: 'GET',
    path: '/v0/agreements/{id}/state',
    operationId: 'getAgreementState',
    scope: 'agreements.read',
    annotations: READ_ONLY,
  },
  {
    name: 'get_input_history',
    title: 'Get input history',
    description:
      'Returns recorded input submissions for an agreement, with pagination and filtering. Use this to inspect which events have been submitted, whether each is PENDING, FINALIZED, or FAILED, and who signed each (signer: the signing wallet, absent when the transaction does not name one signer).',
    method: 'GET',
    path: '/v0/agreements/{id}/inputs',
    operationId: 'listAgreementInputs',
    scope: 'agreements.read',
    annotations: READ_ONLY,
  },
  {
    name: 'validate_agreement',
    title: 'Validate agreement structure',
    description:
      'Checks only the authored agreement JSON document and returns participant variable keys, input IDs, state IDs, and warnings. This does not validate deployment values, participant wallet addresses, signer, or permit data — use preflight_deployment for that. Iterate on the agreement JSON until this returns no blocking warnings. Requires the agreements.write scope.',
    method: 'POST',
    path: '/v0/agreements/validate-template',
    operationId: 'validateAgreementTemplate',
    scope: 'agreements.write',
    annotations: READ_ONLY,
  },
  {
    name: 'deploy_agreement',
    title: 'Deploy agreement',
    description:
      'Deploys authored agreement JSON using an EIP-712 permit; the API submits the on-chain transaction and returns the deployed agreement record. Provide a pre-signed permit (signer, deadline, signature), or call prepare_deployment_typed_data first to obtain the payload to sign. Always run preflight_deployment before deploying. Requires the agreements.write scope.',
    method: 'POST',
    path: '/v0/agreements/deploy-with-permit',
    operationId: 'deployAgreementWithPermit',
    scope: 'agreements.write',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'submit_input',
    title: 'Submit input with permit',
    description:
      'Submits a signed input to a deployed agreement, advancing its on-chain lifecycle. The input ID and values must match an input defined by the agreement JSON, and the signer must be allowed by that input. Provide a pre-signed permit (signer, deadline, signature), or call prepare_input_typed_data first. Requires the agreements.write scope.',
    method: 'POST',
    path: '/v0/agreements/{id}/input',
    operationId: 'submitAgreementInputWithPermit',
    scope: 'agreements.write',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'preflight_deployment',
    title: 'Preflight deployment request',
    description:
      'Checks whether authored agreement JSON plus target chain, deployment values, participant wallet mappings, and observer context are ready for deployment. This does not deploy the agreement and does not require a signature. Always run this before signing a deploy permit. Requires the agreements.write scope.',
    method: 'POST',
    path: '/v0/agreements/validate',
    operationId: 'validateAgreementDeployment',
    scope: 'agreements.write',
    annotations: READ_ONLY,
  },
  ...DRAFT_TOOLS,
] as const;

export function getToolDefinition(name: string): AgreementsMcpToolDefinition {
  const definition = AGREEMENTS_MCP_TOOLS.find((tool) => tool.name === name);
  if (!definition) {
    throw new Error(`Unknown Agreements MCP tool: ${name}`);
  }
  return definition;
}
