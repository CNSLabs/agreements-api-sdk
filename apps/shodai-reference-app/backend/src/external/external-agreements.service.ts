import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, InternalServerErrorException, Logger, UnauthorizedException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { StandaloneConfigService } from '../config/standalone-config.service';
import { AgreementRepository } from '../database/repositories/agreement.repository';
import { AgreementInputRepository } from '../database/repositories/agreement-input.repository';
import { ExternalApiEventRepository } from '../database/repositories/external-api-event.repository';
import { SuppliedNotificationTemplateRepository } from '../database/repositories/supplied-notification-template.repository';
import { accountOwnsAgreement, getTemplateId, initialState, nextState, normalizeAddress, normalizeEmail, refreshDerivedFields, resolveInputIssuerAddresses } from '../agreements/agreement-utils';
import { NotificationCatalogService } from '../notifications/notification-catalog.service';
import type { AgreementTransitionedWebhookEvent } from '@shodai-network/agreements-api-client/webhooks';
import type { ApiClient, AgreementInputRecord } from '@shodai-network/agreements-api-client';

type AgreementsApiClientModule = typeof import('@shodai-network/agreements-api-client');
type AgreementsApiHttpClientModule = typeof import('@shodai-network/agreements-api-client/client');

const importAgreementsApiClientModule = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<AgreementsApiClientModule | AgreementsApiHttpClientModule>;

type InputListingResult = {
  inputs: AgreementInputRecord[];
  pageCount: number;
};

type WebhookReconciliationResult = {
  state: unknown;
  inputCount: number;
  inputPageCount: number;
  latestInputId: string | null;
  skippedReason?: 'lease_lost' | 'stale_delivery';
};

type WebhookReconciliationOptions = {
  isLeaseCurrent?: () => Promise<boolean>;
};

const DEPLOY_TRANSITION_INPUT_ID = '__deploy';

function inputListingAuditMetadata(result: InputListingResult): Record<string, unknown> {
  return {
    inputCount: result.inputs.length,
    pageCount: result.pageCount,
  };
}

@Injectable()
export class ExternalAgreementsService {
  private readonly logger = new Logger(ExternalAgreementsService.name);

  constructor(
    private readonly config: StandaloneConfigService,
    private readonly agreements: AgreementRepository,
    private readonly inputs: AgreementInputRepository,
    private readonly externalEvents: ExternalApiEventRepository,
    private readonly notificationCatalog: NotificationCatalogService,
    private readonly suppliedNotificationTemplates: SuppliedNotificationTemplateRepository,
  ) {}

  async validateAgreementTemplate(agreement: any) {
    if (this.config.externalApiBaseUrl === 'mock') {
      return {
        templateId: getTemplateId(agreement) || null,
        participantVariableKeys: this.getParticipantVariableKeys(agreement),
        inputIds: Object.keys(agreement?.execution?.inputs || {}),
        stateIds: Object.keys(agreement?.execution?.states || {}),
        warnings: [],
      };
    }
    return this.externalApiCall(
      'validate-template',
      '/v0/agreements/validate-template',
      async () => (await this.externalApiClient()).validateTemplate(agreement || {}),
    );
  }

  async validateDirectAgreement(body: any) {
    const payload = this.directAgreementPayload({
      ...body,
      chainId: this.getAgreementChainId(body),
    });
    if (this.config.externalApiBaseUrl === 'mock') {
      return {
        templateId: getTemplateId(payload.agreement) || null,
        participantVariableKeys: this.getParticipantVariableKeys(payload.agreement),
        participants: payload.participants,
        observers: payload.observers?.map((observer: any) => normalizeEmail(String(observer || ''))).filter(Boolean) || [],
        variables: {
          ...(payload.initValues || {}),
          ...Object.fromEntries((payload.participants || [])
            .filter((participant: any) => participant.variableKey && participant.walletAddress)
            .map((participant: any) => [participant.variableKey, normalizeAddress(participant.walletAddress)])),
        },
        contributors: (payload.participants || []).map((participant: any) => normalizeAddress(participant.walletAddress)).filter(Boolean),
        warnings: [],
      };
    }
    return this.externalApiCall(
      'validate-deployment',
      '/v0/agreements/validate',
      async () => (await this.externalApiClient()).validateDeployment(payload),
    );
  }

  async deployWithPermit(id: string, body: any, user: any) {
    const agreement = await this.getReadableAgreement(id, user);
    // Participants and observers may read a draft. Deploying it is the owner's
    // alone, by the rule that guards draft edits: without this, anyone named on
    // a draft could deploy it with a wallet and values of their own. The API
    // cannot make this check, because it sees every deployment as this app's
    // account. The signer may be any wallet of the owner's account.
    if (!accountOwnsAgreement(agreement, user)) throw new ForbiddenException('Only the owner can deploy this draft');
    if (agreement.status !== 'Draft') throw new ConflictException('Agreement is already deployed');
    this.assertPermitSignerAuthorized(body.signer, user);
    const signedDocUri = this.getPermitDocUri(body.docUri, agreement.docUri, agreement.json);
    const initValues = this.getDeployInitValues(agreement, body);
    const notificationTemplate = await this.resolveNotificationTemplate(agreement);

    const directPayload = this.directAgreementPayload({
      agreement: agreement.json,
      chainId: this.getAgreementChainId(agreement),
      displayName: agreement.displayName,
      docUri: signedDocUri,
      initValues,
      notificationTemplate,
      participants: (agreement.participants || []).map(({ status, ...entry }: any) => entry),
      observers: agreement.observers || [],
      signer: body.signer,
      deadline: body.deadline,
      signature: body.signature,
    });

    const isMockExternal = this.config.externalApiBaseUrl === 'mock';
    const externalValidation: any = isMockExternal
      ? null
      : await this.externalApiCall(
        'validate-deployment',
        '/v0/agreements/validate',
        async () => (await this.externalApiClient()).validateDeployment({
          agreement: directPayload.agreement,
          chainId: directPayload.chainId,
          initValues: directPayload.initValues,
          participants: directPayload.participants,
          observers: directPayload.observers,
        }),
        { agreementId: agreement.id },
      );
    const externalRecord: any = isMockExternal
      ? this.mockDeployResult(agreement)
      : await this.externalApiCall(
        'deploy-with-permit',
        '/v0/agreements/deploy-with-permit',
        async () => (await this.externalApiClient()).deployWithPermit(directPayload as any),
        { agreementId: agreement.id },
      );
    if (!externalRecord.id) {
      throw new InternalServerErrorException('External API deploy response did not include an agreement id');
    }

    const now = new Date().toISOString();

    // Deploying through a permit is durable, not synchronous: if the platform
    // could not broadcast, it records a resumable operation and answers with a
    // pending record — status Draft, an operationLifecycle, a transaction hash,
    // and no address. Treating that as deployed is how an agreement ends up
    // looking live locally while the platform has never heard of it, and why
    // its state and input reads then 404. An address is the only proof of
    // deployment; the agreement id is never a substitute for one.
    // The address is the proof: a pending response never carries one, because
    // the contract does not exist yet. Status corroborates but cannot be relied
    // on alone — treat an explicit Draft as pending, and absent status with a
    // real address as deployed.
    const deployed = !!externalRecord.address && externalRecord.status !== 'Draft';
    if (!deployed) {
      Object.assign(agreement, {
        externalAgreementId: externalRecord.id,
        status: 'Draft',
        chainId: externalRecord.chainId || directPayload.chainId,
        docUri: externalRecord.docUri || directPayload.docUri,
        variables: externalRecord.variables || externalValidation?.variables || initValues,
        participants: externalRecord.participants || agreement.participants,
        observers: externalRecord.observers || agreement.observers || [],
        // Mirror the platform's operation summary verbatim: whatever detail
        // the platform adds to pendingOperation next flows through this app
        // with zero changes here. The synthesized fallback only covers a
        // platform old enough not to send it.
        pendingOperation: externalRecord.pendingOperation ?? {
          kind: 'deployment',
          submissionId: externalRecord.operationId ?? null,
          operationLifecycle: externalRecord.operationLifecycle ?? null,
          txHash: externalRecord.transactionHash ?? null,
          createdAt: now,
          updatedAt: now,
        },
        updatedAt: now,
      });
      await this.agreements.upsertOne({ id: agreement.id }, agreement);
      this.logger.warn(
        `Deployment for agreement ${agreement.id} is pending on the platform ` +
        `(operation ${externalRecord.operationId ?? 'unknown'}, lifecycle ${externalRecord.operationLifecycle ?? 'unknown'}); ` +
        'the agreement is not deployed yet.',
      );
      return agreement;
    }

    // The platform clears pendingOperation on promotion; the mirror follows.
    delete agreement.pendingOperation;
    Object.assign(agreement, {
      externalAgreementId: externalRecord.id || agreement.externalAgreementId,
      address: externalRecord.address,
      status: 'Deployed',
      chainId: externalRecord.chainId || directPayload.chainId,
      docUri: externalRecord.docUri || directPayload.docUri,
      state: externalRecord.state || agreement.state || initialState(agreement.json),
      onChain: externalRecord.onChain || { owner: normalizeAddress(body.signer), mock: isMockExternal },
      variables: externalRecord.variables || externalValidation?.variables || initValues,
      participants: externalRecord.participants || agreement.participants,
      observers: externalRecord.observers || agreement.observers || [],
      // The deploy transaction is included but not yet final; the frontend
      // counts confirmations from this hash to show deployment finality.
      transactionHash: externalRecord.transactionHash ?? null,
      updatedAt: now,
    });
    refreshDerivedFields(agreement, [normalizeAddress(body.signer)]);
    await this.agreements.upsertOne({ id: agreement.id }, agreement);
    return agreement;
  }

  async submitInput(id: string, body: any, user: any, options: { chainId?: unknown } = {}) {
    const agreement = await this.getReadableAgreement(id, user, options);
    if (agreement.status !== 'Deployed') throw new ConflictException('Cannot submit inputs to a Draft agreement. Deploy it first.');
    this.assertSignerMayIssueInput(agreement, body);

    const externalAgreementId = agreement.externalAgreementId || agreement.id;
    const previousState = agreement.state;
    let externalStateAfterInput: any = null;
    const inputRecord: any = this.config.externalApiBaseUrl === 'mock'
      ? this.mockInputResult(agreement, body, user)
      : await this.externalApiCall(
        'submit-input',
        `/v0/agreements/${encodeURIComponent(externalAgreementId)}/input`,
        async () => (await this.externalApiClient()).submitAgreementInput(externalAgreementId, body),
        { agreementId: agreement.id, externalAgreementId },
      );

    const isMockExternal = this.config.externalApiBaseUrl === 'mock';
    await this.upsertInputMirror(inputRecord, agreement);

    if (!isMockExternal) {
      // The state has legitimately not changed yet at this point: the input
      // stays PENDING for the finality window, and the webhook reconciliation
      // is what advances the mirror. This read only picks up a state the
      // platform already recognizes — e.g. a resumed operation whose input
      // finalized long ago. A null state (first input, nothing projected yet)
      // and a failed read are both normal here, not alarming.
      try {
        externalStateAfterInput = await this.externalApiCall(
          'read-state-after-input',
          `/v0/agreements/${encodeURIComponent(externalAgreementId)}/state`,
          async () => (await this.externalApiClient()).getAgreementState(externalAgreementId),
          { agreementId: agreement.id, externalAgreementId },
        );
      } catch (error) {
        this.logger.log(
          `Post-submit state read for agreement ${agreement.id} failed; the webhook reconciliation will refresh state: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    agreement.variables = { ...(agreement.variables || {}), ...(body.values || {}) };
    agreement.lastInputId = inputRecord.inputId;
    agreement.lastInputAt = inputRecord.createdAt;
    // Never advance the mirror's state locally: guessing the post-input state
    // before finality is the overclaiming the PENDING/FINALIZED model exists
    // to prevent. Outside mock mode the state moves only when the platform
    // says it has (this read, or the webhook reconciliation that follows
    // finalization). Mock mode keeps the instant transition by design.
    agreement.state = isMockExternal
      ? nextState(agreement.json, previousState, inputRecord.inputId) || previousState || initialState(agreement.json)
      : externalStateAfterInput?.state || agreement.state || initialState(agreement.json);
    refreshDerivedFields(agreement, [normalizeAddress(body.signer)]);
    agreement.updatedAt = new Date().toISOString();
    await this.agreements.upsertOne({ id: agreement.id }, agreement);
    return inputRecord;
  }

  async reconcileAgreementMirrorFromWebhook(
    agreement: any,
    event: AgreementTransitionedWebhookEvent,
    options: WebhookReconciliationOptions = {},
  ): Promise<WebhookReconciliationResult> {
    const externalAgreementId = event.data.agreementId;
    const metadata = { agreementId: agreement.id, externalAgreementId, webhookEventId: event.id };
    let externalRecord: any = null;
    let externalState: any = null;
    let externalInputs: any[] = [];
    let externalInputPageCount = 0;

    if (this.config.externalApiBaseUrl === 'mock') {
      externalState = { status: agreement.status || 'Deployed', state: event.data.toState };
    } else {
      const client = await this.externalApiClient();
      externalRecord = await this.externalApiCall(
        'webhook-read-agreement',
        `/v0/agreements/${encodeURIComponent(externalAgreementId)}`,
        () => client.getAgreement(externalAgreementId),
        metadata,
      );
      externalState = await this.externalApiCall(
        'webhook-read-state',
        `/v0/agreements/${encodeURIComponent(externalAgreementId)}/state`,
        () => client.getAgreementState(externalAgreementId),
        metadata,
      );
      externalInputs = await this.externalApiCall(
        'webhook-list-inputs',
        `/v0/agreements/${encodeURIComponent(externalAgreementId)}/inputs`,
        () => this.listAllExternalInputs(client, externalAgreementId),
        metadata,
        inputListingAuditMetadata,
      ).then((result) => {
        externalInputPageCount = result.pageCount;
        return result.inputs;
      });
    }

    const sortedInputs = [...externalInputs].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const latestInput = sortedInputs.at(-1);
    const inputVariables = Object.assign({}, ...sortedInputs.map((input) => input.values || {}));
    const webhookInputId = event.data.inputId === DEPLOY_TRANSITION_INPUT_ID ? undefined : event.data.inputId;
    const latestInputId = latestInput?.inputId || webhookInputId || agreement.lastInputId;
    const latestInputAt = latestInput?.createdAt || agreement.lastInputAt;
    const now = new Date().toISOString();
    const result = {
      state: externalState?.state || externalRecord?.state || event.data.toState || agreement.state,
      inputCount: externalInputs.length,
      inputPageCount: externalInputPageCount,
      latestInputId: latestInput?.inputId || null,
    };

    if (options.isLeaseCurrent && !(await options.isLeaseCurrent())) {
      return { ...result, skippedReason: 'lease_lost' };
    }

    const mirror = {
      ...agreement,
      externalAgreementId: externalRecord?.id || externalAgreementId || agreement.externalAgreementId,
      address: externalRecord?.address || agreement.address,
      status: externalRecord?.status || externalState?.status || agreement.status || 'Deployed',
      chainId: externalRecord?.chainId || agreement.chainId,
      docUri: externalRecord?.docUri || agreement.docUri,
      displayName: externalRecord?.displayName || agreement.displayName,
      state: externalState?.state || externalRecord?.state || event.data.toState || agreement.state,
      onChain: externalRecord?.onChain || agreement.onChain,
      variables: {
        ...(agreement.variables || {}),
        ...(externalRecord?.variables || {}),
        ...inputVariables,
      },
      participants: externalRecord?.participants || agreement.participants || [],
      observers: externalRecord?.observers || agreement.observers || [],
      ...(latestInputId ? { lastInputId: latestInputId } : {}),
      ...(latestInputAt ? { lastInputAt: latestInputAt } : {}),
      lastWebhookEventId: event.id,
      lastWebhookEventAt: event.createdAt,
      lastWebhookEventType: event.type,
      updatedAt: now,
    };
    refreshDerivedFields(mirror);
    const updated = await this.agreements.updateWebhookMirrorIfFresh(agreement.id, event.createdAt, mirror);
    if (!updated) {
      return { ...result, skippedReason: 'stale_delivery' };
    }
    await Promise.all(externalInputs.map((input) => this.upsertInputMirror(input, mirror)));

    return {
      state: mirror.state,
      inputCount: externalInputs.length,
      inputPageCount: externalInputPageCount,
      latestInputId: latestInput?.inputId || null,
    };
  }

  async readState(id: string, user: any, options: { chainId?: unknown } = {}) {
    const agreement = await this.getReadableAgreement(id, user, options);
    if (agreement.status !== 'Deployed') return { status: agreement.status, state: agreement.state || null };
    if (this.config.externalApiBaseUrl === 'mock') return { status: agreement.status, state: agreement.state || null };
    const externalAgreementId = agreement.externalAgreementId || agreement.id;
    const external: any = await this.externalApiCall(
      'read-state',
      `/v0/agreements/${encodeURIComponent(externalAgreementId)}/state`,
      async () => (await this.externalApiClient()).getAgreementState(externalAgreementId),
      { agreementId: agreement.id, externalAgreementId },
    );
    agreement.state = external.state || agreement.state;
    agreement.status = external.status || agreement.status;
    agreement.updatedAt = new Date().toISOString();
    await this.agreements.upsertOne({ id: agreement.id }, agreement);
    return external;
  }

  async listInputs(id: string, user: any, userId?: string | null, options: { chainId?: unknown } = {}) {
    const agreement = await this.getReadableAgreement(id, user, options);
    if (agreement.status === 'Deployed' && this.config.externalApiBaseUrl !== 'mock') {
      const externalInputs = await this.externalApiCall(
        'list-inputs',
        `/v0/agreements/${encodeURIComponent(agreement.externalAgreementId || agreement.id)}/inputs`,
        async () => this.listAllExternalInputs(
          await this.externalApiClient(),
          agreement.externalAgreementId || agreement.id,
          userId ? { userId } : undefined,
        ),
        { agreementId: agreement.id, externalAgreementId: agreement.externalAgreementId || agreement.id },
        inputListingAuditMetadata,
      ).then((result) => result.inputs);
      await Promise.all(externalInputs.map((input) => this.upsertInputMirror(input, agreement)));
      return externalInputs;
    }
    return (await this.inputs.find({ agreementId: agreement.id }))
      .filter((entry) => !userId || entry.userId === userId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /**
   * The notification rules to deploy with: the ones supplied with this draft
   * when there are any, otherwise the catalog's for the agreement's template.
   * Either way they go out as webhook rules, and this app sends the email
   * when the events come back.
   */
  private async resolveNotificationTemplate(agreement: any) {
    const supplied = await this.suppliedNotificationTemplates.findByAgreementId(agreement.id);
    if (supplied) {
      return this.notificationCatalog.withExternalWebhookChannel(supplied.template as any);
    }
    return this.notificationCatalog.getExternalWebhookTemplateByAgreementTemplateId(
      getTemplateId(agreement.json) || '',
    );
  }

  private getPermitDocUri(bodyDocUri: unknown, agreementDocUri: unknown, agreementJson: any) {
    const bodyValue = typeof bodyDocUri === 'string' && bodyDocUri.trim() ? bodyDocUri : undefined;
    if (bodyValue) return bodyValue;
    const storedValue = typeof agreementDocUri === 'string' && agreementDocUri.trim() ? agreementDocUri : undefined;
    if (storedValue) return storedValue;
    const metadataId = agreementJson?.metadata?.id;
    return metadataId === undefined || metadataId === null ? undefined : `ipfs://agreement/${metadataId}`;
  }

  private directAgreementPayload(body: any) {
    return {
      agreement: body?.agreement || {},
      displayName: body?.displayName,
      ...(body?.notificationTemplate ? { notificationTemplate: body.notificationTemplate } : {}),
      chainId: body?.chainId,
      docUri: body?.docUri,
      initValues: body?.initValues || {},
      participants: Array.isArray(body?.participants) ? body.participants : [],
      observers: Array.isArray(body?.observers) ? body.observers : [],
      signer: body?.signer,
      deadline: body?.deadline,
      signature: body?.signature,
    };
  }

  private getDeployInitValues(agreement: any, body: any): Record<string, unknown> {
    const stored = isPlainRecord(agreement?.variables) ? agreement.variables : {};
    const signed = isPlainRecord(body?.initValues) ? body.initValues : undefined;
    return signed ? { ...stored, ...signed } : stored;
  }

  private async upsertInputMirror(inputRecord: any, agreement: any) {
    // Only a real address may key an input mirror. Falling back to an agreement
    // id produces a record that looks addressed but matches nothing on chain,
    // and inputs are only submittable against a deployed agreement, so a
    // missing address here means the caller got ahead of the deployment rather
    // than that a default is needed.
    const agreementAddress = normalizeAddress(inputRecord.agreementAddress) ||
      normalizeAddress(agreement.address) ||
      inputRecord.agreementAddress ||
      agreement.address;
    if (!agreementAddress) {
      throw new InternalServerErrorException(
        `Cannot mirror an input for agreement ${agreement.id}: it has no on-chain address`,
      );
    }
    const mirrored = {
      ...inputRecord,
      agreementAddress,
      agreementId: agreement.id,
      chainId: inputRecord.chainId || agreement.chainId || this.config.defaultAgreementChainId,
      values: inputRecord.values || {},
      createdAt: inputRecord.createdAt || new Date().toISOString(),
      updatedAt: inputRecord.updatedAt || new Date().toISOString(),
    };
    const txHash = typeof mirrored.txHash === 'string' && mirrored.txHash
      ? mirrored.txHash.toLowerCase()
      : null;
    const dedupeKey = txHash
      ? `tx:${txHash}`
      : `input:${String(mirrored.inputId || '')}:${String(mirrored.createdAt || '')}`;
    const legacyFilter = txHash
      ? {
        agreementId: agreement.id,
        chainId: mirrored.chainId,
        txHash: { $regex: `^${escapeRegex(txHash)}$`, $options: 'i' },
      }
      : {
        agreementId: agreement.id,
        chainId: mirrored.chainId,
        inputId: mirrored.inputId,
        createdAt: mirrored.createdAt,
      };
    await this.inputs.upsertInputMirror(
      { agreementId: agreement.id, chainId: mirrored.chainId, dedupeKey },
      {
        ...mirrored,
        txHash: txHash || mirrored.txHash,
        dedupeKey,
      },
      legacyFilter,
    );
  }

  private getParticipantVariableKeys(agreement: any) {
    const variables = agreement?.variables || agreement?.fields || {};
    return Object.entries(variables)
      .filter(([, value]: any) => value?.subtype === 'participant' || value?.type === 'participant')
      .map(([key]) => key);
  }

  private async getReadableAgreement(id: string, user: any, options: { chainId?: unknown } = {}) {
    const lookup = await this.agreements.findByIdentifier(id, {
      chainId: this.parseLookupChainId(options.chainId),
    });
    if (lookup.ambiguous) {
      throw new BadRequestException('Agreement address matches multiple chains; include chainId or use the local agreement id');
    }
    const agreement = lookup.agreement;
    if (!agreement) throw new ForbiddenException('Agreement not found');
    const walletAddresses = user.wallets?.map((wallet: any) => normalizeAddress(wallet.address)).filter(Boolean) || [];
    const email = normalizeEmail(user.email || '');
    const canRead = walletAddresses.some((wallet) => wallet && (wallet === agreement.owner || (agreement.contributors || []).includes(wallet)))
      || (email && (agreement.observers || []).includes(email))
      || (email && (agreement.participants || []).some((entry: any) => normalizeEmail(entry.email || '') === email));
    if (!canRead) throw new ForbiddenException('You do not have access to this agreement');
    return agreement;
  }

  /**
   * Inputs are signed by whichever wallet the agreement names as the input's
   * issuer, not necessarily by a wallet on the submitting user's account —
   * users bring their own EOAs, and the EIP-712 permit is what proves key
   * control. So this checks the signer against the agreement's issuer rule
   * rather than against the user's wallets (which is why it differs from the
   * deploy-time assertPermitSignerAuthorized below).
   *
   * Stored variables take precedence over submitted values when resolving the
   * issuer — the chain checks the issuer against the agreement's pre-input
   * state, so a submission that reassigns its own issuer variable is still
   * judged by who holds the role now, and merging values first would 403 a
   * signer the chain accepts. Submitted values only fill variables with no
   * stored value (a counterparty joining), mirroring the frontend resolver.
   * When no issuer resolves at all the check defers to the chain, where the
   * permit signature is verified regardless.
   */
  private assertSignerMayIssueInput(agreement: any, body: any) {
    const signer = normalizeAddress(body.signer);
    if (!signer) throw new BadRequestException('Signer must be a valid wallet address');

    const inputDef = agreement.json?.execution?.inputs?.[body.inputId];
    if (!inputDef) return;

    const issuerAddresses = resolveInputIssuerAddresses(
      inputDef.issuer,
      agreement.variables,
      body.values,
    );
    if (issuerAddresses.length === 0) return;

    if (!issuerAddresses.includes(signer)) {
      throw new ForbiddenException(
        `Input "${body.inputId}" must be signed by ${issuerAddresses.join(' or ')}; the permit was signed by ${signer}. Connect the expected wallet and sign again.`,
      );
    }
  }

  private assertPermitSignerAuthorized(signer: string, user: any) {
    const normalizedSigner = normalizeAddress(signer);
    const wallets = [
      ...(user.wallets?.map((wallet: any) => normalizeAddress(wallet.address)) || []),
      ...(this.config.nodeEnv === 'test'
        ? String(process.env.AGREEMENTS_E2E_ADDITIONAL_WALLETS || '').split(',').map((entry) => normalizeAddress(entry)).filter(Boolean)
        : []),
    ];
    if (!normalizedSigner || !wallets.includes(normalizedSigner)) throw new UnauthorizedException('Authenticated wallet address is required');
  }

  private async externalApiClient(): Promise<ApiClient> {
    if (!this.config.externalApiBaseUrl || !this.config.externalApiKey) {
      throw new InternalServerErrorException('EXTERNAL_API_BASE_URL and EXTERNAL_API_KEY are required for deployed agreement operations');
    }
    const { ApiClient } = await importAgreementsApiClientModule('@shodai-network/agreements-api-client/client') as AgreementsApiHttpClientModule;
    return new ApiClient({
      baseUrl: this.config.externalApiBaseUrl,
      apiKey: this.config.externalApiKey,
    });
  }

  private async listAllExternalInputs(
    client: ApiClient,
    agreementId: string,
    params: { userId?: string } = {},
  ): Promise<InputListingResult> {
    const inputs: AgreementInputRecord[] = [];
    let cursor: string | undefined;
    let pageCount = 0;

    do {
      const page = await client.listAgreementInputs(agreementId, {
        ...params,
        ...(cursor ? { cursor } : {}),
      });
      pageCount += 1;
      inputs.push(...(Array.isArray(page.data) ? page.data : []));
      cursor = page.pageInfo?.nextCursor || undefined;
    } while (cursor);

    return { inputs, pageCount };
  }

  private async externalApiCall<T>(
    operation: string,
    apiPath: string,
    call: () => Promise<T>,
    metadata: Record<string, unknown> = {},
    resultMetadata: (result: T) => Record<string, unknown> = () => ({}),
  ): Promise<T> {
    const event = {
      id: randomUUID(),
      type: 'external_api_request',
      operation,
      path: apiPath,
      mock: false,
      createdAt: new Date().toISOString(),
      ...metadata,
    };
    try {
      const result = await call();
      await this.externalEvents.insertOne({ ...event, ...resultMetadata(result), ok: true });
      return result;
    } catch (error: any) {
      await this.externalEvents.insertOne({ ...event, error: error?.message || String(error) });
      if (typeof error?.status === 'number') {
        throw new HttpException(error?.message || 'External API request failed', error.status);
      }
      throw error;
    }
  }

  private mockDeployResult(agreement: any) {
    if (this.config.nodeEnv !== 'test') {
      throw new InternalServerErrorException('Mock external API is disabled outside tests');
    }
    return {
      id: agreement.id,
      address: this.deterministicAddress(`deploy:${agreement.id}`),
      chainId: agreement.chainId || this.config.defaultAgreementChainId,
      status: 'Deployed',
      state: initialState(agreement.json),
      variables: agreement.variables || {},
    };
  }

  private mockInputResult(agreement: any, body: any, user: any) {
    if (this.config.nodeEnv !== 'test') {
      throw new InternalServerErrorException('Mock external API is disabled outside tests');
    }
    return {
      agreementAddress: agreement.address || agreement.id,
      chainId: agreement.chainId || this.config.defaultAgreementChainId,
      inputId: body.inputId,
      userId: user.platformUserId,
      txHash: `0x${createHash('sha256').update(`${agreement.id}:${body.inputId}:${Date.now()}`).digest('hex')}`,
      blockNumber: undefined,
      payload: '0x',
      values: body.values || {},
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private deterministicAddress(seed: string) {
    return `0x${createHash('sha256').update(seed).digest('hex').slice(0, 40)}`;
  }

  private getAgreementChainId(source: any) {
    try {
      return this.config.normalizeAgreementChainId(source?.chainId);
    } catch {
      const supported = this.config.getSupportedAgreementChains().map((chain) => chain.chainId).join(', ');
      throw new BadRequestException(`Unsupported chainId. Supported chain IDs: ${supported}`);
    }
  }

  private parseLookupChainId(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const chainId = Number(value);
    if (!Number.isSafeInteger(chainId) || chainId <= 0) {
      throw new BadRequestException('chainId must be a positive integer');
    }
    return chainId;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
