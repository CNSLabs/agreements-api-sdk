import { BadRequestException } from '@nestjs/common';
import { getTemplateId, normalizeAddress, normalizeEmail } from './agreement-utils';

/**
 * A draft created from an agreement that an operator supplies, instead of
 * from a catalog template.
 *
 * The catalog is public: its templates are listed and read without a login.
 * An agreement that must not be published that way is supplied with this
 * request and kept on the one draft it creates. The request is accepted on the
 * admin route alone, behind the service token.
 */
export type SuppliedDraftRequest = {
  ownerEmail: string;
  ownerWalletAddress?: string;
  chainId: unknown;
  displayName: string;
  agreement: Record<string, any>;
  templateId: string;
  notificationTemplate?: SuppliedNotificationTemplate;
  initValues: Record<string, unknown>;
  docUri?: string;
};

export type SuppliedNotificationTemplate = {
  metadata?: Record<string, any>;
  rules: Array<Record<string, any>>;
};

/** The service accepts at most this many rules with one agreement. */
const MAX_NOTIFICATION_RULES = 50;

/**
 * Check the request body and return its known fields. Throws a
 * BadRequestException that lists every problem found.
 *
 * The notification rules get a structural check here, so that a wrong file is
 * refused when the draft is created. The service checks them in full when the
 * agreement is deployed.
 */
export function parseSuppliedDraftRequest(body: unknown): SuppliedDraftRequest {
  const problems: string[] = [];
  const input = isPlainRecord(body) ? body : {};
  if (!isPlainRecord(body)) problems.push('the request body must be a JSON object');

  const ownerEmail = normalizeEmail(typeof input.ownerEmail === 'string' ? input.ownerEmail : '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    problems.push('ownerEmail must be the email address of the user who will own the draft');
  }

  let ownerWalletAddress: string | undefined;
  if (input.ownerWalletAddress !== undefined) {
    ownerWalletAddress = normalizeAddress(String(input.ownerWalletAddress));
    if (!ownerWalletAddress) problems.push('ownerWalletAddress must be a wallet address');
  }

  if (input.chainId === undefined || input.chainId === null || input.chainId === '') {
    problems.push('chainId is required');
  }

  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (input.displayName !== undefined && typeof input.displayName !== 'string') {
    problems.push('displayName must be a string');
  }

  const agreement = isPlainRecord(input.agreement) ? input.agreement : {};
  if (!isPlainRecord(input.agreement)) {
    problems.push('agreement must be the agreement JSON');
  } else if (!isPlainRecord(agreement.execution)) {
    problems.push('agreement.execution is missing: this does not look like an agreement JSON');
  }
  const rawTemplateId = getTemplateId(agreement);
  const templateId = typeof rawTemplateId === 'string' ? rawTemplateId.trim() : '';
  if (isPlainRecord(input.agreement) && !templateId) {
    problems.push('agreement.metadata.templateId is required: give the agreement its own template id');
  }

  const notificationTemplate = input.notificationTemplate === undefined
    ? undefined
    : parseNotificationTemplate(input.notificationTemplate, problems);

  if (input.initValues !== undefined && !isPlainRecord(input.initValues)) {
    problems.push('initValues must be an object of variable values');
  }
  if (input.docUri !== undefined && typeof input.docUri !== 'string') {
    problems.push('docUri must be a string');
  }

  if (problems.length > 0) {
    throw new BadRequestException(`The supplied draft was refused: ${problems.join('; ')}`);
  }

  return {
    ownerEmail,
    ...(ownerWalletAddress ? { ownerWalletAddress } : {}),
    chainId: input.chainId,
    displayName,
    agreement,
    templateId,
    ...(notificationTemplate ? { notificationTemplate } : {}),
    initValues: isPlainRecord(input.initValues) ? input.initValues : {},
    ...(typeof input.docUri === 'string' && input.docUri.trim() ? { docUri: input.docUri.trim() } : {}),
  };
}

function parseNotificationTemplate(value: unknown, problems: string[]): SuppliedNotificationTemplate | undefined {
  if (!isPlainRecord(value)) {
    problems.push('notificationTemplate must be an object with a rules array');
    return undefined;
  }
  if (value.metadata !== undefined && !isPlainRecord(value.metadata)) {
    problems.push('notificationTemplate.metadata must be an object');
  }
  if (!Array.isArray(value.rules) || value.rules.length === 0) {
    problems.push('notificationTemplate.rules must be a list of at least one rule');
    return undefined;
  }
  if (value.rules.length > MAX_NOTIFICATION_RULES) {
    problems.push(`notificationTemplate.rules must hold at most ${MAX_NOTIFICATION_RULES} rules`);
  }

  const seenIds = new Set<string>();
  value.rules.forEach((rule, index) => {
    const at = `notificationTemplate.rules[${index}]`;
    if (!isPlainRecord(rule)) {
      problems.push(`${at} must be an object`);
      return;
    }
    if (typeof rule.id !== 'string' || !rule.id.trim()) {
      problems.push(`${at}.id is required`);
    } else if (seenIds.has(rule.id)) {
      problems.push(`${at}.id repeats "${rule.id}"`);
    } else {
      seenIds.add(rule.id);
    }
    if (!isPlainRecord(rule.trigger) || typeof rule.trigger.type !== 'string') {
      problems.push(`${at}.trigger must be an object with a type`);
    }
    if (!Array.isArray(rule.recipients) || rule.recipients.some((recipient) => typeof recipient !== 'string')) {
      problems.push(`${at}.recipients must be a list of strings`);
    }
    if (!isPlainRecord(rule.notification)) {
      problems.push(`${at}.notification must be an object`);
    } else {
      if (typeof rule.notification.subject !== 'string') problems.push(`${at}.notification.subject must be a string`);
      if (typeof rule.notification.body !== 'string') problems.push(`${at}.notification.body must be a string`);
    }
  });

  return {
    ...(isPlainRecord(value.metadata) ? { metadata: value.metadata } : {}),
    rules: value.rules as Array<Record<string, any>>,
  };
}

function isPlainRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
