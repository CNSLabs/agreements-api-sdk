import { API_BASE_PATH } from './constants.js';

/** Join base URL and path into a single URL string. */
export function joinUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = path.trim().startsWith('/') ? path.trim() : `/${path.trim()}`;
  return `${normalizedBase}${normalizedPath}`;
}

/** Well-known Agreements API paths under {@link API_BASE_PATH}. */
export const agreementsApiPaths = {
  openapiJson: () => `${API_BASE_PATH}/openapi.json`,
  health: () => `${API_BASE_PATH}/health`,
  webhooks: () => `${API_BASE_PATH}/webhooks`,
  webhook: (id: string) => `${API_BASE_PATH}/webhooks/${encodeURIComponent(id)}`,
  webhookTest: (id: string) => `${API_BASE_PATH}/webhooks/${encodeURIComponent(id)}/test`,
  agreements: () => `${API_BASE_PATH}/agreements`,
  agreementsValidate: () => `${API_BASE_PATH}/agreements/validate`,
  agreementsValidateTemplate: () => `${API_BASE_PATH}/agreements/validate-template`,
  agreementsDeployWithPermit: () => `${API_BASE_PATH}/agreements/deploy-with-permit`,
  agreementDocument: (documentId: string) => `${API_BASE_PATH}/agreements/documents/${encodeURIComponent(documentId)}`,
  agreement: (id: string) => `${API_BASE_PATH}/agreements/${encodeURIComponent(id)}`,
  agreementState: (id: string) => `${API_BASE_PATH}/agreements/${encodeURIComponent(id)}/state`,
  agreementPrivateValues: (id: string) => `${API_BASE_PATH}/agreements/${encodeURIComponent(id)}/private-values`,
  agreementInputs: (id: string) => `${API_BASE_PATH}/agreements/${encodeURIComponent(id)}/inputs`,
  agreementInput: (id: string) => `${API_BASE_PATH}/agreements/${encodeURIComponent(id)}/input`,
  templates: () => `${API_BASE_PATH}/templates`,
  templatesCheck: () => `${API_BASE_PATH}/templates/check`,
  template: (templateId: string) => `${API_BASE_PATH}/templates/${encodeURIComponent(templateId)}`,
  drafts: () => `${API_BASE_PATH}/drafts`,
  draft: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}`,
  draftChanges: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}/changes`,
  draftLink: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}/link`,
  draftCheck: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}/check`,
  draftPrepare: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}/prepare`,
  draftDeploy: (id: string) => `${API_BASE_PATH}/drafts/${encodeURIComponent(id)}/deploy`,
  inputDrafts: () => `${API_BASE_PATH}/input-drafts`,
  inputDraft: (id: string) => `${API_BASE_PATH}/input-drafts/${encodeURIComponent(id)}`,
  inputDraftChanges: (id: string) => `${API_BASE_PATH}/input-drafts/${encodeURIComponent(id)}/changes`,
  inputDraftLink: (id: string) => `${API_BASE_PATH}/input-drafts/${encodeURIComponent(id)}/link`,
  inputDraftPrepare: (id: string) => `${API_BASE_PATH}/input-drafts/${encodeURIComponent(id)}/prepare`,
  inputDraftSubmit: (id: string) => `${API_BASE_PATH}/input-drafts/${encodeURIComponent(id)}/submit`,
} as const;

/** Read `execution.inputs` keys from a parsed agreement object (BYOT shape). */
export function getExecutionInputIds(agreementJson: Record<string, unknown> | null | undefined): string[] {
  if (!agreementJson || typeof agreementJson !== 'object') return [];
  const execution = agreementJson.execution;
  if (!execution || typeof execution !== 'object' || Array.isArray(execution)) return [];
  const inputs = (execution as Record<string, unknown>).inputs;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return [];
  return Object.keys(inputs);
}
