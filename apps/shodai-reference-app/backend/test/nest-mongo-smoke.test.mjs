import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MongoClient } from 'mongodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../..');
const serviceToken = 'test-service-token';
const require = createRequire(import.meta.url);
const vendoredTemplateIds = [
  'did:template:customer-invoice-prototype-v1',
  'did:template:mou-v1',
  'did:template:purchase-order-auto-pay-actions-v1',
  'did:template:service-retainer-manual-balance-v0-1',
  'did:template:service-retainer-onchain-balance-v0-1',
];
let backendSourceRegistered = false;

// The backend's own start command, run directly instead of through the package
// manager. A signal sent to this child then reaches the server itself. Through
// pnpm the signal stops pnpm and, on Linux, leaves the server running: it keeps
// this process's pipes open and the test run never ends.
const backendRoot = path.join(appRoot, 'backend');
const [, ...backendStartArgs] = JSON.parse(await fs.readFile(path.join(backendRoot, 'package.json'), 'utf8')).scripts.start.split(' ');

function spawnBackend(env) {
  return spawn(process.execPath, backendStartArgs, {
    cwd: backendRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('Nest backend fails fast when required production config is missing', async () => {
  const port = 4590 + Math.floor(Math.random() * 200);
  const child = spawnBackend({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SHELL: process.env.SHELL,
    NODE_ENV: 'production',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: '',
    MONGO_DB_NAME: '',
    DYNAMIC_ENVIRONMENT_ID: '',
    VITE_DYNAMIC_ENVIRONMENT_ID: '',
    DYNAMIC_API_TOKEN: '',
    EXTERNAL_API_BASE_URL: '',
    EXTERNAL_API_KEY: '',
    SHODAI_WEBHOOK_SECRET: '',
    FRONTEND_BASE_URL: '',
    SERVICE_AUTH_TOKEN: '',
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0, logs);
  assert.match(logs, /Missing required Shodai reference app config/);
  assert.match(logs, /MONGO_URI/);
  assert.match(logs, /DYNAMIC_ENVIRONMENT_ID/);
  assert.match(logs, /EXTERNAL_API_KEY/);
  assert.match(logs, /SHODAI_WEBHOOK_SECRET/);
  assert.match(logs, /FRONTEND_BASE_URL/);
});

test('Nest backend refuses test-only mock external API configuration at runtime', async () => {
  const port = 4590 + Math.floor(Math.random() * 200);
  const child = spawnBackend({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SHELL: process.env.SHELL,
    NODE_ENV: 'production',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: 'mongodb://localhost:27017',
    MONGO_DB_NAME: `standalone_agreements_runtime_config_${process.pid}_${port}`,
    DYNAMIC_ENVIRONMENT_ID: 'runtime-dynamic-env',
    DYNAMIC_API_TOKEN: 'runtime-dynamic-token',
    EXTERNAL_API_BASE_URL: 'mock',
    EXTERNAL_API_KEY: 'runtime-external-key',
    SHODAI_WEBHOOK_SECRET: 'whsec_runtime',
    FRONTEND_BASE_URL: 'http://localhost:5184/agreements/',
    SERVICE_AUTH_TOKEN: serviceToken,
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0, logs);
  assert.match(logs, /EXTERNAL_API_BASE_URL=mock is only allowed under NODE_ENV=test/);
});

test('Nest backend rejects local or private external API base URLs during normal runtime', async () => {
  const urls = [
    'http://localhost:4005',
    'http://127.0.0.1:4005',
    'http://0.0.0.0:4005',
    'http://10.0.0.5:4005',
    'http://172.16.0.5:4005',
    'http://192.168.1.5:4005',
  ];

  for (const externalApiBaseUrl of urls) {
    const port = 4590 + Math.floor(Math.random() * 200);
    const child = spawnBackend({
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SHELL: process.env.SHELL,
      NODE_ENV: 'production',
      AGREEMENTS_BACKEND_PORT: String(port),
      MONGO_URI: 'mongodb://localhost:27017',
      MONGO_DB_NAME: `standalone_agreements_runtime_config_${process.pid}_${port}`,
      DYNAMIC_ENVIRONMENT_ID: 'runtime-dynamic-env',
      DYNAMIC_API_TOKEN: 'runtime-dynamic-token',
      EXTERNAL_API_BASE_URL: externalApiBaseUrl,
      ALLOW_LOCAL_EXTERNAL_API: 'false',
      EXTERNAL_API_KEY: 'runtime-external-key',
      SHODAI_WEBHOOK_SECRET: 'whsec_runtime',
      FRONTEND_BASE_URL: 'http://localhost:5184/agreements/',
      SERVICE_AUTH_TOKEN: serviceToken,
    });

    let logs = '';
    child.stdout.on('data', (chunk) => {
      logs += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      logs += chunk.toString();
    });

    const [code] = await once(child, 'exit');
    assert.notEqual(code, 0, `${externalApiBaseUrl}\n${logs}`);
    assert.match(logs, /EXTERNAL_API_BASE_URL must target the real Shodai API unless ALLOW_LOCAL_EXTERNAL_API=true is set/, externalApiBaseUrl);
  }
});

test('Nest backend rejects test-only Dynamic tokens during normal runtime', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const port = 4790 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_runtime_auth_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'production',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    DYNAMIC_ENVIRONMENT_ID: 'runtime-dynamic-env',
    DYNAMIC_API_TOKEN: 'runtime-dynamic-token',
    EXTERNAL_API_BASE_URL: 'https://external-api.example.test',
    EXTERNAL_API_KEY: 'runtime-external-key',
    SHODAI_WEBHOOK_SECRET: 'whsec_runtime',
    FRONTEND_BASE_URL: 'http://localhost:5184/agreements/',
    SERVICE_AUTH_TOKEN: serviceToken,
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForHealth(port, child, () => logs);
    const runtimeDevToken = tokenFor({
      userId: 'runtime-dev-token-user',
      email: 'runtime-dev-token@example.com',
      wallet: '0x1111111111111111111111111111111111111111',
    });
    const response = await fetch(`http://localhost:${port}/auth-api/auth/signin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: runtimeDevToken }),
    });
    const responseBody = await readJsonResponse(response);
    assert.equal(response.status, 200, JSON.stringify(responseBody));
    assert.deepEqual(responseBody, {
      success: false,
      error: 'Development Dynamic tokens are disabled',
    });

    const protectedResponse = await fetch(`http://localhost:${port}/auth-api/auth/validate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runtimeDevToken}` },
    });
    assert.equal(protectedResponse.status, 401, await protectedResponse.text());
    assert.equal(await mongoClient.db(dbName).collection('platform_users').countDocuments(), 0);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Legacy migration validates exports before writes, preserves IDs, and is idempotent', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_migration_test_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  const validDir = await fs.mkdtemp(path.join(os.tmpdir(), 'standalone-agreements-migration-valid-'));
  const invalidDir = await fs.mkdtemp(path.join(os.tmpdir(), 'standalone-agreements-migration-invalid-'));
  const malformedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'standalone-agreements-migration-malformed-'));
  const malformedJsonDir = await fs.mkdtemp(path.join(os.tmpdir(), 'standalone-agreements-migration-malformed-json-'));
  const duplicateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'standalone-agreements-migration-duplicate-'));
  try {
    const db = mongoClient.db(dbName);
    await writeExport(validDir, migrationFixtureExport());

    const valid = await runMigration(validDir, { dbName, dryRun: true });
    assert.equal(valid.code, 0, valid.output);
    const summary = JSON.parse(valid.stdout);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.collections.template_access, 2);
    assert.equal(summary.mappings.platform_users, 1);
    assert.equal(await db.collection('platform_users').countDocuments(), 0);
    assert.equal(await db.collection('migration_mappings').countDocuments(), 0);

    const importResult = await runMigration(validDir, { dbName, dryRun: false });
    assert.equal(importResult.code, 0, importResult.output);
    const importSummary = JSON.parse(importResult.stdout);
    assert.equal(importSummary.dryRun, false);
    assert.equal(importSummary.mappingDocuments.latest, true);
    assert.equal(await db.collection('platform_users').countDocuments(), 1);
    assert.equal(await db.collection('user_identities').countDocuments(), 1);
    assert.equal(await db.collection('user_contacts').countDocuments(), 1);
    assert.equal(await db.collection('user_wallets').countDocuments(), 1);
    assert.equal(await db.collection('agreements').countDocuments(), 1);
    assert.equal(await db.collection('agreement_inputs').countDocuments(), 1);
    assert.equal(await db.collection('template_access').countDocuments(), 2);
    assert.equal(await db.collection('migration_mappings').countDocuments(), 2);
    assert.equal(await db.collection('platform_users').countDocuments({ _id: { $exists: true }, id: 'user-1' }), 1);
    const importedUser = await db.collection('platform_users').findOne({ id: 'user-1' });
    assert.notDeepEqual(importedUser._id, { $oid: '64f000000000000000000001' });
    assert.equal(importedUser.email, 'owner@example.com');
    assert.deepEqual(await db.collection('template_access').findOne(
      { kind: 'global-default' },
      { projection: { _id: 0 } },
    ), {
      kind: 'global-default',
      templateIds: ['did:template:mou-v1'],
    });

    const rerunResult = await runMigration(validDir, { dbName, dryRun: false });
    assert.equal(rerunResult.code, 0, rerunResult.output);
    assert.equal(await db.collection('platform_users').countDocuments(), 1);
    assert.equal(await db.collection('template_access').countDocuments(), 2);
    assert.equal(await db.collection('migration_mappings').countDocuments(), 2);
    const mapping = await db.collection('migration_mappings').findOne({ id: importSummary.id }, { projection: { _id: 0 } });
    assert.equal(mapping.preservedIds, true);
    assert.equal(mapping.mappings.platform_users[0].sourceMongoId, '64f000000000000000000001');
    assert.deepEqual(mapping.mappings.agreements[0].targetFilter, { id: 'agreement-1' });

    await writeExport(invalidDir, {
      users: [{ id: 'user-1' }],
      user_contacts: [{ id: 'contact-1', userId: 'missing-user', type: 'email', valueNormalized: 'missing@example.com' }],
      agreements: [{ id: 'agreement-1' }],
      agreement_inputs: [{ id: 'input-1', agreementId: 'missing-agreement', inputId: 'sign' }],
      template_access: [
        { kind: 'global-default', platformUserId: 'user-1', templateIds: ['did:template:mou-v1'] },
        { kind: 'user-whitelist', platformUserId: 'missing-user', templateIds: ['did:template:mou-v1'] },
      ],
    });

    const invalidCountBefore = await db.collection('platform_users').countDocuments();
    const invalid = await runMigration(invalidDir, { dbName, dryRun: false });
    assert.notEqual(invalid.code, 0, invalid.output);
    assert.match(invalid.output, /references missing platform user missing-user/);
    assert.match(invalid.output, /references missing agreement missing-agreement/);
    assert.match(invalid.output, /global-default must not include platformUserId/);
    assert.equal(await db.collection('platform_users').countDocuments(), invalidCountBefore);

    await fs.writeFile(path.join(malformedDir, 'users.json'), JSON.stringify([{ id: 'user-1' }, null], null, 2));
    const malformed = await runMigration(malformedDir, { dbName, dryRun: false });
    assert.notEqual(malformed.code, 0, malformed.output);
    assert.match(malformed.output, /users\.json\[1\] must be an object/);
    assert.equal(await db.collection('platform_users').countDocuments(), invalidCountBefore);

    await fs.writeFile(path.join(malformedJsonDir, 'users.json'), '[{"id":"user-1"},');
    const malformedJson = await runMigration(malformedJsonDir, { dbName, dryRun: false });
    assert.notEqual(malformedJson.code, 0, malformedJson.output);
    assert.match(malformedJson.output, /users\.json contains malformed JSON/);
    assert.equal(await db.collection('platform_users').countDocuments(), invalidCountBefore);

    await writeExport(duplicateDir, {
      users: [{ id: 'user-1' }, { id: 'user-1' }],
      template_access: [
        { kind: 'global-default', templateIds: ['did:template:mou-v1'] },
        { kind: 'global-default', templateIds: ['did:template:msa-v1'] },
        { kind: 'user-whitelist', platformUserId: 'missing-user', templateIds: [42] },
      ],
    });
    const duplicate = await runMigration(duplicateDir, { dbName, dryRun: false });
    assert.notEqual(duplicate.code, 0, duplicate.output);
    assert.match(duplicate.output, /platform_users contains duplicate domain key user-1/);
    assert.match(duplicate.output, /template_access contains duplicate domain key global-default/);
    assert.match(duplicate.output, /templateIds must contain non-empty strings/);
    assert.equal(await db.collection('platform_users').countDocuments(), invalidCountBefore);
  } finally {
    await fs.rm(validDir, { recursive: true, force: true });
    await fs.rm(invalidDir, { recursive: true, force: true });
    await fs.rm(malformedDir, { recursive: true, force: true });
    await fs.rm(malformedJsonDir, { recursive: true, force: true });
    await fs.rm(duplicateDir, { recursive: true, force: true });
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Agreements API client emits the outbound external API contract used by the reference app bridge', async () => {
  const { ApiClient } = await import(pathToFileURL(path.join(
    appRoot,
    'backend/node_modules/@shodai-network/agreements-api-client/dist/client.js',
  )).href);
  const calls = [];
  const client = new ApiClient({
    baseUrl: 'https://external-api.example.test',
    apiKey: 'external-key',
    fetch: async (url, init = {}) => {
      calls.push({
        url: String(url),
        method: init.method,
        headers: init.headers,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (String(url).endsWith('/deploy-with-permit')) {
        return jsonResponse(201, successEnvelope({ id: 'agr_1', address: '0x1111111111111111111111111111111111111111', chainId: init.body ? JSON.parse(String(init.body)).chainId : undefined, state: 'Active' }));
      }
      if (String(url).endsWith('/input')) {
        return jsonResponse(201, successEnvelope({ agreementAddress: 'agr_1', inputId: 'submit', status: 'PENDING' }));
      }
      if (String(url).endsWith('/agr_1')) {
        return jsonResponse(200, successEnvelope({ id: 'agr_1', address: '0x1111111111111111111111111111111111111111', chainId: 59141, state: 'Active' }));
      }
      if (String(url).endsWith('/state')) {
        return jsonResponse(200, successEnvelope({ state: 'Active' }));
      }
      return jsonResponse(200, listEnvelope([]));
    },
  });

  const deployResult = await client.deployWithPermit({ agreement: { metadata: { id: 'template-1' } }, displayName: 'SDK contract test', chainId: 59141, signer: '0x1111111111111111111111111111111111111111', deadline: 1, signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b` });
  const inputResult = await client.submitAgreementInput('agr_1', { inputId: 'submit', values: { ok: true }, signer: '0x1111111111111111111111111111111111111111' });
  const agreementResult = await client.getAgreement('agr_1');
  const stateResult = await client.getAgreementState('agr_1');
  const inputsPage = await client.listAgreementInputs('agr_1', { userId: 'platform-user-1' });

  assert.deepEqual(calls.map((call) => [call.method, call.url]), [
    ['POST', 'https://external-api.example.test/v0/agreements/deploy-with-permit'],
    ['POST', 'https://external-api.example.test/v0/agreements/agr_1/input'],
    ['GET', 'https://external-api.example.test/v0/agreements/agr_1'],
    ['GET', 'https://external-api.example.test/v0/agreements/agr_1/state'],
    ['GET', 'https://external-api.example.test/v0/agreements/agr_1/inputs?userId=platform-user-1'],
  ]);
  for (const call of calls) {
    assert.equal(call.headers['X-API-Key'], 'external-key');
    assert.equal(call.headers.Accept, 'application/json');
  }
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
  assert.equal(calls[0].body.chainId, 59141);
  assert.equal(calls[0].body.signer, '0x1111111111111111111111111111111111111111');
  assert.deepEqual(calls[1].body.values, { ok: true });
  assert.equal(deployResult.id, 'agr_1');
  assert.equal(inputResult.inputId, 'submit');
  assert.equal(agreementResult.id, 'agr_1');
  assert.equal(stateResult.state, 'Active');
  assert.deepEqual(inputsPage.data, []);
  assert.equal(inputsPage.pageInfo.nextCursor, null);
});

test('Notification catalog normalizes templates for external webhook deployment', async () => {
  const previousDir = process.env.NOTIFICATION_TEMPLATES_DIR;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shodai-notification-templates-'));
  try {
    process.env.NOTIFICATION_TEMPLATES_DIR = tempDir;
    await fs.writeFile(path.join(tempDir, 'mou.notifications.json'), JSON.stringify({
      metadata: {
        id: 'ntpl:mou-v1',
        agreementTemplateId: 'did:template:mou-v1',
        version: '1.0.0',
      },
      rules: [
        {
          id: 'agreement-deployed',
          name: 'Agreement Deployed',
          trigger: { type: 'onTransition', inputs: ['__deploy'] },
          recipients: ['*'],
          notification: { channel: 'email', subject: 'Ready', body: 'Go' },
        },
      ],
    }));
    const { NotificationCatalogService } = requireBackendSource('notifications/notification-catalog.service.ts');
    const service = new NotificationCatalogService();

    const template = await service.getExternalWebhookTemplateByAgreementTemplateId('did:template:mou-v1');

    assert.equal(template.metadata.id, 'ntpl:mou-v1');
    assert.equal(template.rules[0].notification.channel, 'external_webhook');
  } finally {
    if (previousDir === undefined) {
      delete process.env.NOTIFICATION_TEMPLATES_DIR;
    } else {
      process.env.NOTIFICATION_TEMPLATES_DIR = previousDir;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('External deploy attaches matching external webhook notification template', async () => {
  const { ExternalAgreementsService } = requireBackendSource('external/external-agreements.service.ts');
  const agreement = {
    id: 'draft-with-notifications-1',
    status: 'Draft',
    chainId: 59141,
    displayName: 'Draft With Notifications',
    owner: '0x1111111111111111111111111111111111111111',
    json: {
      metadata: { templateId: 'did:template:mou-v1' },
      execution: { initialize: { initialState: 'PENDING' }, states: { PENDING: {} }, inputs: {} },
      variables: {},
    },
    variables: {},
    participants: [{ variableKey: 'partyA', walletAddress: '0x1111111111111111111111111111111111111111', status: 'accepted' }],
    observers: ['observer@example.com'],
  };
  const deployBodies = [];
  const service = new ExternalAgreementsService(
    {
      externalApiBaseUrl: 'https://external-api.example.test',
      externalApiKey: 'external-key',
      defaultAgreementChainId: 59141,
      normalizeAgreementChainId: () => 59141,
    },
    {
      findByIdentifier: async () => ({ agreement, ambiguous: false }),
      findOne: async () => agreement,
      upsertOne: async (_filter, doc) => Object.assign(agreement, doc),
    },
    { upsertInputMirror: async () => undefined },
    { insertOne: async () => undefined },
    {
      getExternalWebhookTemplateByAgreementTemplateId: async () => ({
        metadata: { id: 'ntpl:mou-v1', agreementTemplateId: 'did:template:mou-v1', version: '1.0.0' },
        rules: [
          {
            id: 'agreement-deployed',
            name: 'Agreement Deployed',
            trigger: { type: 'onTransition', inputs: ['__deploy'] },
            recipients: ['*'],
            notification: { channel: 'external_webhook', subject: 'Ready', body: 'Go' },
          },
        ],
      }),
    },
    { findByAgreementId: async () => null },
  );
  service.externalApiClient = async () => ({
    validateDeployment: async () => ({ variables: {}, participants: [], observers: [] }),
    deployWithPermit: async (body) => {
      deployBodies.push(body);
      return { id: 'agr_notification_1', address: '0x2222222222222222222222222222222222222222', chainId: 59141, state: 'PENDING' };
    },
  });

  await service.deployWithPermit('draft-with-notifications-1', {
    signer: '0x1111111111111111111111111111111111111111',
    deadline: 1,
    signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
  }, {
    wallets: [{ address: '0x1111111111111111111111111111111111111111' }],
  });

  assert.equal(deployBodies.length, 1);
  assert.equal(deployBodies[0].notificationTemplate.metadata.id, 'ntpl:mou-v1');
  assert.equal(deployBodies[0].notificationTemplate.rules[0].notification.channel, 'external_webhook');
});

test('Notification email service sends SES email and records delivery audit', async () => {
  const { NotificationEmailService } = requireBackendSource('notifications/notification-email.service.ts');
  const deliveryRecords = new Map();
  const repository = {
    findByWebhookEventId: async (eventId) => deliveryRecords.get(eventId) || null,
    markSending: async (eventId, document) => {
      deliveryRecords.set(eventId, {
        ...(deliveryRecords.get(eventId) || {}),
        ...document,
        webhookEventId: eventId,
        status: 'sending',
        attemptCount: (deliveryRecords.get(eventId)?.attemptCount || 0) + 1,
      });
    },
    markSent: async (eventId, patch) => {
      deliveryRecords.set(eventId, { ...deliveryRecords.get(eventId), ...patch, status: 'sent' });
    },
    markFailed: async (eventId, error) => {
      deliveryRecords.set(eventId, { ...deliveryRecords.get(eventId), status: 'failed', error: String(error) });
    },
  };
  const sentCommands = [];
  const service = new NotificationEmailService({
    awsRegion: 'us-east-2',
    sesFromAddress: '"Shodai Agreements" <notifications@example.com>',
    sesConfigurationSet: '',
    frontendBaseUrl: 'http://localhost:5184/agreements/',
  }, repository, {
    findOne: async (filter) => filter.externalAgreementId === 'agr_1'
      ? { id: 'local-agreement-1', externalAgreementId: 'agr_1' }
      : null,
  });
  service.client = {
    send: async (command) => {
      sentCommands.push(command);
      return { MessageId: 'ses-message-1' };
    },
  };

  const result = await service.deliverTriggeredNotification({
    id: 'evt_notification_1',
    type: 'agreement.notification.triggered',
    apiVersion: '2026-06-01',
    createdAt: '2026-06-24T10:00:00.000Z',
    data: {
      agreementId: 'agr_1',
      agreementName: 'Test Agreement',
      templateId: 'did:template:mou-v1',
      notificationTemplateId: 'ntpl:mou-v1',
      ruleId: 'agreement-deployed',
      triggerType: 'onTransition',
      recipient: 'Recipient@Example.com',
      notification: {
        subject: 'Ready',
        title: 'Ready to sign',
        body: 'Please sign.',
        ctaLabel: 'Sign now',
        attachmentStrategy: { type: 'customerInvoicePdf', variant: 'manual-balance-invoice-v1' },
      },
      variables: {
        invoiceNumber: 'INV-100',
        invoiceDate: '2026-06-24',
        invoiceLineItems: 'date,description,quantity,rate,amount\n2026-06-24,Design work,2,100,200',
        retainerCeiling: 1000,
        retainerFloor: 250,
        retainerBalanceBeforeInvoice: 300,
        serviceProviderName: 'Provider LLC',
        clientName: 'Client Inc.',
        tokenSymbol: 'USDC',
      },
      transition: { fromState: '', toState: 'PENDING', inputId: '__deploy', occurredAt: '2026-06-24T10:00:00.000Z' },
    },
  });

  assert.equal(result.messageId, 'ses-message-1');
  assert.equal(sentCommands.length, 1);
  assert.equal(deliveryRecords.get('evt_notification_1').status, 'sent');
  assert.equal(deliveryRecords.get('evt_notification_1').recipient, 'recipient@example.com');
  assert.equal(deliveryRecords.get('evt_notification_1').localAgreementId, 'local-agreement-1');
  const commandInput = sentCommands[0].input;
  assert.ok(commandInput.Content.Raw?.Data, 'expected raw MIME email when attachmentStrategy is present');
  const rawEmail = Buffer.from(commandInput.Content.Raw.Data).toString('utf8');
  assert.match(rawEmail, /Content-Type: multipart\/mixed/);
  assert.match(rawEmail, /Content-Disposition: attachment; filename="/);
  assert.match(rawEmail, /Subject: Ready/);
  // The HTML part is base64 in the raw message; the wordmark is this environment's own.
  const htmlPart = rawEmail.split('Content-Type: text/html; charset="UTF-8"')[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  const html = Buffer.from(htmlPart.replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.match(html, /src="http:\/\/localhost:5184\/agreements\/images\/shodai-wordmark-dark\.png"/);
});

test('The notification email shows the wordmark as a PNG that the frontend serves', async () => {
  const { WORDMARK_PATH, wrapNotificationHtml } = requireBackendSource('notifications/notification-email-html.ts');

  // Mail clients, Gmail among them, do not show an SVG image.
  assert.match(WORDMARK_PATH, /\.png$/);
  // The frontend serves its public folder under its base address, so the file has to be there.
  const file = await fs.readFile(path.join(appRoot, 'frontend/public', WORDMARK_PATH));
  assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'the wordmark file is a PNG');

  const forEnvironment = wrapNotificationHtml({
    subject: 'Ready',
    body: 'Please sign.',
    wordmarkUrl: `https://alpha.example.test/agreements/${WORDMARK_PATH}`,
  });
  assert.match(forEnvironment, new RegExp(`<img alt="Shodai" src="https://alpha\\.example\\.test/agreements/${WORDMARK_PATH.replace('.', '\\.')}"`));
  assert.doesNotMatch(forEnvironment, /\.svg/);

  const byDefault = wrapNotificationHtml({ subject: 'Ready', body: 'Please sign.' });
  assert.match(byDefault, new RegExp(`src="https://app\\.shodai\\.network/agreements/${WORDMARK_PATH.replace('.', '\\.')}"`));
});

test('Webhook event repository enforces processing lease ownership before completion', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_webhook_lease_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  try {
    const { WebhookEventRepository } = requireBackendSource('database/repositories/webhook-event.repository.ts');
    const db = mongoClient.db(dbName);
    const repo = new WebhookEventRepository({ collection: async (name) => db.collection(name) });
    const now = new Date().toISOString();

    const cases = [
      {
        name: 'processed',
        apply: (eventId, lockToken) => repo.markProcessed(eventId, lockToken, { processedAction: 'current_worker' }),
        expected: { status: 'processed', processedAction: 'current_worker' },
      },
      {
        name: 'retry',
        apply: (eventId, lockToken) => repo.markRetryScheduled(eventId, lockToken, '2026-06-02T18:30:00.000Z', 'agreement_not_found', new Error('missing'), { processedAction: 'retry_worker' }),
        expected: { status: 'retry_scheduled', processedAction: 'retry_worker', retryReason: 'agreement_not_found' },
      },
      {
        name: 'ignored',
        apply: (eventId, lockToken) => repo.markIgnored(eventId, lockToken, 'stale_delivery', { processedAction: 'ignore_worker' }),
        expected: { status: 'ignored', processedAction: 'ignore_worker', ignoredReason: 'stale_delivery' },
      },
      {
        name: 'dead',
        apply: (eventId, lockToken) => repo.markDeadLetter(eventId, lockToken, 'reconciliation_failed', new Error('failed'), { processedAction: 'dead_worker' }),
        expected: { status: 'dead_letter', processedAction: 'dead_worker', deadLetterReason: 'reconciliation_failed' },
      },
    ];

    for (const entry of cases) {
      const eventId = `evt_lease_guard_${entry.name}`;
      await db.collection('webhook_events').insertOne({
        eventId,
        status: 'processing',
        lockToken: 'current-lock-token',
        lockedAt: now,
        receivedAt: now,
        updatedAt: now,
        payload: { type: 'agreement.transitioned' },
      });

      assert.equal(await entry.apply(eventId, 'stale-lock-token'), false);
      assert.deepEqual(await db.collection('webhook_events').findOne(
        { eventId },
        { projection: { _id: 0, status: 1, lockToken: 1, processedAction: 1 } },
      ), {
        status: 'processing',
        lockToken: 'current-lock-token',
      });

      assert.equal(await entry.apply(eventId, 'current-lock-token'), true);
      assert.deepEqual(await db.collection('webhook_events').findOne(
        { eventId },
        { projection: { _id: 0, status: 1, lockToken: 1, processedAction: 1, retryReason: 1, ignoredReason: 1, deadLetterReason: 1 } },
      ), entry.expected);
    }
  } finally {
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Agreement input mirror upserts dedupe concurrently by agreement, chain, and stable key', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_input_dedupe_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  let collections = null;
  try {
    const { MongoCollectionsService } = requireBackendSource('database/mongo-collections.service.ts');
    const { AgreementInputRepository } = requireBackendSource('database/repositories/agreement-input.repository.ts');
    collections = new MongoCollectionsService({
      mongoUri,
      mongoDbName: dbName,
      nodeEnv: 'test',
    });
    await collections.ensureIndexes();
    const repo = new AgreementInputRepository(collections);
    const key = { agreementId: 'agreement-dedupe-1', chainId: 59141, dedupeKey: `tx:0x${'1'.repeat(64)}` };
    const now = new Date().toISOString();

    await Promise.all(Array.from({ length: 8 }, (_, index) => repo.upsertInputMirror(key, {
      ...key,
      agreementAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      inputId: 'accept',
      txHash: `0x${'1'.repeat(64)}`,
      status: 'FINALIZED',
      values: { index },
      createdAt: now,
      updatedAt: new Date(Date.now() + index).toISOString(),
    })));

    const mirrored = await mongoClient.db(dbName).collection('agreement_inputs').find(
      { agreementId: 'agreement-dedupe-1', chainId: 59141, dedupeKey: key.dedupeKey },
      { projection: { _id: 0, agreementId: 1, chainId: 1, dedupeKey: 1 } },
    ).toArray();
    assert.deepEqual(mirrored, [key]);

    const legacyTxHash = `0x${'A'.repeat(64)}`;
    const normalizedLegacyTxHash = legacyTxHash.toLowerCase();
    const legacyKey = { agreementId: 'agreement-dedupe-legacy', chainId: 59141, dedupeKey: `tx:${normalizedLegacyTxHash}` };
    await mongoClient.db(dbName).collection('agreement_inputs').insertOne({
      agreementId: legacyKey.agreementId,
      chainId: legacyKey.chainId,
      agreementAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      inputId: 'legacyAccept',
      txHash: legacyTxHash,
      status: 'FINALIZED',
      values: { before: true },
      createdAt: now,
      updatedAt: now,
    });
    await repo.upsertInputMirror(
      legacyKey,
      {
        ...legacyKey,
        agreementAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        inputId: 'legacyAccept',
        txHash: normalizedLegacyTxHash,
        status: 'FINALIZED',
        values: { after: true },
        createdAt: now,
        updatedAt: now,
      },
      {
        agreementId: legacyKey.agreementId,
        chainId: legacyKey.chainId,
        txHash: { $regex: `^${normalizedLegacyTxHash}$`, $options: 'i' },
      },
    );
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ agreementId: legacyKey.agreementId }), 1);
    assert.deepEqual(await mongoClient.db(dbName).collection('agreement_inputs').findOne(
      { agreementId: legacyKey.agreementId },
      { projection: { _id: 0, agreementId: 1, chainId: 1, dedupeKey: 1, txHash: 1, values: 1 } },
    ), {
      ...legacyKey,
      txHash: normalizedLegacyTxHash,
      values: { after: true },
    });
  } finally {
    await collections?.onModuleDestroy();
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Deploying records a pending deployment when the platform could not broadcast', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_pending_deploy_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  try {
    const db = mongoClient.db(dbName);
    const service = createMockExternalAgreementsService(db);
    // Deploying through a permit is durable: when the platform cannot broadcast
    // it stores a resumable operation and answers with a pending record — Draft,
    // an operationLifecycle, a transaction hash, and no address. The agreement
    // is not deployed, and recording it as such is what leaves the app showing a
    // live agreement the platform has never persisted.
    service.notificationCatalog = { getExternalWebhookTemplateByAgreementTemplateId: async () => null };
    service.config.externalApiBaseUrl = 'https://external-api.example.test';
    service.config.getSupportedAgreementChains = () => [{ chainId: 59141, network: 'linea-sepolia', factoryAddress: `0x${'2'.repeat(40)}` }];
    service.config.isSupportedAgreementChain = (chainId) => chainId === 59141;
    service.config.normalizeAgreementChainId = (chainId) => {
      const parsed = Number(chainId ?? 59141);
      if (parsed !== 59141) throw new Error('unsupported');
      return parsed;
    };
    service.externalApiCall = async (operation) => {
      if (operation === 'validate-deployment') return { variables: {} };
      return {
        id: 'external-pending-1',
        status: 'Draft',
        operationId: 'operation-pending-1',
        operationLifecycle: 'transaction_ready',
        transactionHash: `0x${'9'.repeat(64)}`,
        chainId: 59141,
        pendingOperation: {
          kind: 'deployment',
          submissionId: 'operation-pending-1',
          operationLifecycle: 'transaction_ready',
          txHash: `0x${'9'.repeat(64)}`,
          createdAt: '2026-08-18T00:00:00.000Z',
          updatedAt: '2026-08-18T00:00:01.000Z',
        },
      };
    };

    await db.collection('agreements').insertOne({
      id: 'pending-deploy-local-1',
      ownerUserId: 'user-1',
      owner: '0x1111111111111111111111111111111111111111',
      status: 'Draft',
      chainId: 59141,
      json: { metadata: { templateId: 'did:template:mou-v1' }, execution: { initialize: { initialState: 'START' }, states: { START: {} } } },
      variables: {},
      participants: [],
      observers: [],
    });

    const result = await service.deployWithPermit(
      'pending-deploy-local-1',
      { signer: '0x1111111111111111111111111111111111111111', deadline: 1, signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b` },
      { platformUserId: 'user-1', id: 'user-1', wallets: [{ address: '0x1111111111111111111111111111111111111111' }] },
    );

    assert.equal(result.status, 'Draft');
    // The platform's operation summary is mirrored verbatim, not re-derived:
    // new platform detail must reach this app's records with no code change.
    assert.deepEqual(result.pendingOperation, {
      kind: 'deployment',
      submissionId: 'operation-pending-1',
      operationLifecycle: 'transaction_ready',
      txHash: `0x${'9'.repeat(64)}`,
      createdAt: '2026-08-18T00:00:00.000Z',
      updatedAt: '2026-08-18T00:00:01.000Z',
    });
    // The agreement id must never stand in for a contract address.
    assert.equal(result.address, undefined);
    assert.notEqual(result.address, 'pending-deploy-local-1');

    const persisted = await db.collection('agreements').findOne({ id: 'pending-deploy-local-1' }, { projection: { _id: 0 } });
    assert.equal(persisted.status, 'Draft');
    assert.equal(persisted.address, undefined);
    assert.equal(persisted.externalAgreementId, 'external-pending-1');
  } finally {
    await mongoClient.db(dbName).dropDatabase().catch(() => {});
    await mongoClient.close();
  }
});

test('Webhook reconciliation does not write local mirrors after lease loss', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_webhook_lease_side_effect_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  try {
    const db = mongoClient.db(dbName);
    const service = createMockExternalAgreementsService(db);
    await insertWebhookAgreement(db, {
      id: 'webhook-lease-side-effect-local-1',
      externalAgreementId: 'external-agreement-lease-side-effect-1',
      address: '0x1212121212121212121212121212121212121212',
      displayName: 'Webhook Lease Side Effect Local Agreement',
      variables: { scope: 'Before lease loss' },
    });
    const agreement = await db.collection('agreements').findOne(
      { id: 'webhook-lease-side-effect-local-1' },
      { projection: { _id: 0 } },
    );

    const result = await service.reconcileAgreementMirrorFromWebhook(
      agreement,
      transitionEvent({
        id: 'evt_webhook_lease_side_effect_1',
        agreementId: 'external-agreement-lease-side-effect-1',
        agreementName: 'Webhook Lease Side Effect Agreement',
        createdAt: '2026-06-02T18:10:00.000Z',
        fromState: 'PENDING_ACCEPTANCE',
        toState: 'ACCEPTED',
        inputId: 'accept',
      }),
      { isLeaseCurrent: async () => false },
    );
    assert.equal(result.skippedReason, 'lease_lost');
    assert.deepEqual(await db.collection('agreements').findOne(
      { id: 'webhook-lease-side-effect-local-1' },
      { projection: { _id: 0, state: 1, lastWebhookEventId: 1, lastWebhookEventAt: 1, variables: 1 } },
    ), {
      state: 'PENDING_ACCEPTANCE',
      variables: { scope: 'Before lease loss' },
    });
    assert.equal(await db.collection('agreement_inputs').countDocuments({ agreementId: 'webhook-lease-side-effect-local-1' }), 0);
  } finally {
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Webhook reconciliation keeps the newer mirror when an older event races after read', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const dbName = `standalone_agreements_webhook_stale_race_${process.pid}_${Math.floor(Math.random() * 10000)}`;
  try {
    const db = mongoClient.db(dbName);
    const service = createMockExternalAgreementsService(db);
    await insertWebhookAgreement(db, {
      id: 'webhook-stale-race-local-1',
      externalAgreementId: 'external-agreement-stale-race-1',
      address: '0x3434343434343434343434343434343434343434',
      displayName: 'Webhook Stale Race Local Agreement',
      variables: { scope: 'Before stale race' },
    });
    await db.collection('agreements').updateOne(
      { id: 'webhook-stale-race-local-1' },
      { $set: { lastWebhookEventAt: '2026-06-02T18:01:00.000Z', lastWebhookEventId: 'evt_webhook_old_read', state: 'PENDING_ACCEPTANCE' } },
    );
    const agreementReadBeforeNewerEvent = await db.collection('agreements').findOne(
      { id: 'webhook-stale-race-local-1' },
      { projection: { _id: 0 } },
    );
    await db.collection('agreements').updateOne(
      { id: 'webhook-stale-race-local-1' },
      {
        $set: {
          lastWebhookEventAt: '2026-06-02T18:05:00.000Z',
          lastWebhookEventId: 'evt_webhook_newer_winner',
          state: 'COMPLETE',
          variables: { scope: 'Newer event won' },
        },
      },
    );

    const result = await service.reconcileAgreementMirrorFromWebhook(
      agreementReadBeforeNewerEvent,
      transitionEvent({
        id: 'evt_webhook_stale_race_loser',
        agreementId: 'external-agreement-stale-race-1',
        agreementName: 'Webhook Stale Race Agreement',
        createdAt: '2026-06-02T18:04:00.000Z',
        fromState: 'PENDING_ACCEPTANCE',
        toState: 'ACCEPTED',
        inputId: 'accept',
      }),
      { isLeaseCurrent: async () => true },
    );
    assert.equal(result.skippedReason, 'stale_delivery');
    assert.deepEqual(await db.collection('agreements').findOne(
      { id: 'webhook-stale-race-local-1' },
      { projection: { _id: 0, state: 1, lastWebhookEventId: 1, lastWebhookEventAt: 1, variables: 1 } },
    ), {
      state: 'COMPLETE',
      lastWebhookEventId: 'evt_webhook_newer_winner',
      lastWebhookEventAt: '2026-06-02T18:05:00.000Z',
      variables: { scope: 'Newer event won' },
    });
  } finally {
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Nest backend persists template access through Mongo-backed admin module', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const port = 4390 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_nest_test_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'test',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    SERVICE_AUTH_TOKEN: serviceToken,
    EXTERNAL_API_BASE_URL: 'mock',
    SHODAI_WEBHOOK_SECRET: 'whsec_test',
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForHealth(port, child, () => logs);

    const token = tokenFor({
      userId: 'nest-mongo-smoke-user',
      email: 'nest-mongo-smoke@example.com',
      wallet: '0x1111111111111111111111111111111111111111',
    });
    const signinResponse = await fetch(`http://localhost:${port}/auth-api/auth/signin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, freshAuth: true }),
    });
    const signinBody = await readJsonResponse(signinResponse);
    assert.equal(signinResponse.status, 200, JSON.stringify(signinBody));
    assert.equal(signinBody.success, true);
    assert.equal(signinBody.user.email, 'nest-mongo-smoke@example.com');
    assert.ok(signinBody.platformUserId);

    const catalogDefaultAvailableResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/templates/available`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const catalogDefaultAvailableBody = await readJsonResponse(catalogDefaultAvailableResponse);
    assert.equal(catalogDefaultAvailableResponse.status, 200, JSON.stringify(catalogDefaultAvailableBody));
    assert.deepEqual(catalogDefaultAvailableBody, {
      defaultTemplateIds: vendoredTemplateIds,
      whitelistedTemplateIds: [],
    });

    const templatesResponse = await fetch(`http://localhost:${port}/agreements-api/templates`);
    const templatesBody = await readJsonResponse(templatesResponse);
    assert.equal(templatesResponse.status, 200, JSON.stringify(templatesBody));
    assert.ok(templatesBody.some((template) => template.templateId === 'did:template:mou-v1'));

    const templateResponse = await fetch(`http://localhost:${port}/agreements-api/templates/${encodeURIComponent('did:template:mou-v1')}`);
    const templateBody = await readJsonResponse(templateResponse);
    assert.equal(templateResponse.status, 200, JSON.stringify(templateBody));
    assert.equal(templateBody.metadata.templateId, 'did:template:mou-v1');

    const telemetryPingResponse = await fetch(`http://localhost:${port}/agreements-api/telemetry/ping`, {
      headers: { 'x-correlation-id': 'nest-smoke-correlation' },
    });
    const telemetryPingBody = await readJsonResponse(telemetryPingResponse);
    assert.equal(telemetryPingResponse.status, 200, JSON.stringify(telemetryPingBody));
    assert.equal(telemetryPingBody.service, 'agreements-api');
    assert.equal(telemetryPingBody.correlationId, 'nest-smoke-correlation');

    const telemetrySmokeResponse = await fetch(`http://localhost:${port}/agreements-api/telemetry/smoke/full-stack?failAt=auth-api`);
    const telemetrySmokeBody = await readJsonResponse(telemetrySmokeResponse);
    assert.equal(telemetrySmokeResponse.status, 500, JSON.stringify(telemetrySmokeBody));

    const unauthorizedDefaultsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/admin/template-access/defaults`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateIds: ['did:template:mou-v1'] }),
    });
    assert.equal(unauthorizedDefaultsResponse.status, 401, await unauthorizedDefaultsResponse.text());

    const wrongServiceTokenResponse = await fetch(`http://localhost:${port}/auth-api/auth/users/get-or-create-with-wallet`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-token': 'wrong-service-token',
      },
      body: JSON.stringify({ email: 'blocked@example.com' }),
    });
    assert.equal(wrongServiceTokenResponse.status, 401, await wrongServiceTokenResponse.text());

    const catalogDefaultAdminResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/admin/template-access/defaults`, {
      headers: { 'x-service-token': serviceToken },
    });
    const catalogDefaultAdminBody = await readJsonResponse(catalogDefaultAdminResponse);
    assert.equal(catalogDefaultAdminResponse.status, 200, JSON.stringify(catalogDefaultAdminBody));
    assert.deepEqual(catalogDefaultAdminBody, {
      kind: 'global-default',
      templateIds: vendoredTemplateIds,
      source: 'catalog-default',
    });

    const defaultsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/admin/template-access/defaults`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-service-token': serviceToken,
      },
      body: JSON.stringify({ templateIds: ['did:example:mou-v1'] }),
    });
    const defaultsBody = await readJsonResponse(defaultsResponse);
    assert.equal(defaultsResponse.status, 200, JSON.stringify(defaultsBody));
    assert.deepEqual(defaultsBody, {
      kind: 'global-default',
      templateIds: ['did:template:mou-v1'],
    });

    const whitelistResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/admin/template-access/${signinBody.platformUserId}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-service-token': serviceToken,
      },
      body: JSON.stringify({ templateIds: ['did:example:service-retainer-manual-balance'] }),
    });
    const whitelistBody = await readJsonResponse(whitelistResponse);
    assert.equal(whitelistResponse.status, 200, JSON.stringify(whitelistBody));
    assert.deepEqual(whitelistBody.templateIds, ['did:template:service-retainer-manual-balance-v0-1']);

    const availableResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/templates/available`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const availableBody = await readJsonResponse(availableResponse);
    assert.equal(availableResponse.status, 200, JSON.stringify(availableBody));
    assert.deepEqual(availableBody, {
      defaultTemplateIds: ['did:template:mou-v1'],
      whitelistedTemplateIds: ['did:template:service-retainer-manual-balance-v0-1'],
    });

    const missingAuthAvailableResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/templates/available`);
    assert.equal(missingAuthAvailableResponse.status, 401, await missingAuthAvailableResponse.text());

    const malformedAuthListResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      headers: { authorization: 'Bearer ' },
    });
    assert.equal(malformedAuthListResponse.status, 401, await malformedAuthListResponse.text());

    const draftResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ templateId: 'did:template:mou-v1', displayName: 'Nest Mongo draft' }),
    });
    const draftBody = await readJsonResponse(draftResponse);
    assert.equal(draftResponse.status, 201, JSON.stringify(draftBody));
    assert.equal(draftBody.status, 'Draft');
    assert.equal(draftBody.displayName, 'Nest Mongo draft');
    assert.equal(draftBody.json.metadata.templateId, 'did:template:mou-v1');

    const tamperedDraftResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        templateId: 'did:template:mou-v1',
        agreement: {
          metadata: { templateId: 'did:template:mou-v1', name: 'Tampered Template' },
          content: { data: 'This should not be persisted.' },
        },
        displayName: 'Tampered body draft',
      }),
    });
    const tamperedDraftBody = await readJsonResponse(tamperedDraftResponse);
    assert.equal(tamperedDraftResponse.status, 201, JSON.stringify(tamperedDraftBody));
    assert.deepEqual(tamperedDraftBody.json, templateBody);

    const serviceRetainerTemplateResponse = await fetch(`http://localhost:${port}/agreements-api/templates/${encodeURIComponent('did:template:service-retainer-manual-balance-v0-1')}`);
    const serviceRetainerTemplateBody = await readJsonResponse(serviceRetainerTemplateResponse);
    assert.equal(serviceRetainerTemplateResponse.status, 200, JSON.stringify(serviceRetainerTemplateBody));
    assert.equal(serviceRetainerTemplateBody.metadata.templateId, 'did:template:service-retainer-manual-balance-v0-1');

    const serviceRetainerDraftResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ templateId: 'did:example:service-retainer-manual-balance', displayName: 'Manual balance retainer draft' }),
    });
    const serviceRetainerDraftBody = await readJsonResponse(serviceRetainerDraftResponse);
    assert.equal(serviceRetainerDraftResponse.status, 201, JSON.stringify(serviceRetainerDraftBody));
    assert.equal(serviceRetainerDraftBody.json.metadata.templateId, 'did:template:service-retainer-manual-balance-v0-1');

    const unauthorizedTemplateResponse = await fetch(`http://localhost:${port}/agreements-api/templates/${encodeURIComponent('did:template:purchase-order-auto-pay-actions-v1')}`);
    const unauthorizedTemplateBody = await readJsonResponse(unauthorizedTemplateResponse);
    assert.equal(unauthorizedTemplateResponse.status, 200, JSON.stringify(unauthorizedTemplateBody));
    const unauthorizedDraftCountBefore = await mongoClient.db(dbName).collection('agreements').countDocuments();
    const unauthorizedDraftResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ templateId: 'did:template:purchase-order-auto-pay-actions-v1', displayName: 'Forbidden purchase order draft' }),
    });
    assert.equal(unauthorizedDraftResponse.status, 403, await unauthorizedDraftResponse.text());
    assert.equal(await mongoClient.db(dbName).collection('agreements').countDocuments(), unauthorizedDraftCountBefore);

    const blankTemplateIdCountBefore = await mongoClient.db(dbName).collection('agreements').countDocuments();
    const blankTemplateIdResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        templateId: ' ',
        displayName: 'Blank template id draft',
      }),
    });
    assert.equal(blankTemplateIdResponse.status, 400, await blankTemplateIdResponse.text());
    assert.equal(await mongoClient.db(dbName).collection('agreements').countDocuments(), blankTemplateIdCountBefore);

    const unknownTemplateIdCountBefore = await mongoClient.db(dbName).collection('agreements').countDocuments();
    const unknownTemplateIdResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        templateId: 'did:template:not-real-v1',
        displayName: 'Unknown template id draft',
      }),
    });
    assert.equal(unknownTemplateIdResponse.status, 400, await unknownTemplateIdResponse.text());
    assert.equal(await mongoClient.db(dbName).collection('agreements').countDocuments(), unknownTemplateIdCountBefore);

    const valuesResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/values`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ values: { effectiveDate: '2026-01-01T00:00:00.000Z' } }),
    });
    const valuesBody = await readJsonResponse(valuesResponse);
    assert.equal(valuesResponse.status, 200, JSON.stringify(valuesBody));
    assert.equal(valuesBody.variables.effectiveDate, '2026-01-01T00:00:00.000Z');

    const participantsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/participants`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        participants: [{
          variableKey: 'clientWalletAddress',
          firstName: 'Pat',
          lastName: 'Participant',
          email: 'Participant@Example.com',
          walletAddress: '0x2222222222222222222222222222222222222222',
        }],
      }),
    });
    const participantsBody = await readJsonResponse(participantsResponse);
    assert.equal(participantsResponse.status, 200, JSON.stringify(participantsBody));
    assert.deepEqual(participantsBody.participants, [{
      variableKey: 'clientWalletAddress',
      firstName: 'Pat',
      lastName: 'Participant',
      email: 'participant@example.com',
      walletAddress: '0x2222222222222222222222222222222222222222',
      status: 'accepted',
    }]);

    const participantToken = tokenFor({
      userId: 'nest-mongo-participant-user',
      email: 'participant@example.com',
      wallet: '0x3333333333333333333333333333333333333333',
    });
    const participantGetResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}`, {
      headers: { authorization: `Bearer ${participantToken}` },
    });
    const participantGetBody = await readJsonResponse(participantGetResponse);
    assert.equal(participantGetResponse.status, 200, JSON.stringify(participantGetBody));
    assert.equal(participantGetBody.id, draftBody.id);

    const removedParticipantsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/participants`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ participants: [] }),
    });
    const removedParticipantsBody = await readJsonResponse(removedParticipantsResponse);
    assert.equal(removedParticipantsResponse.status, 200, JSON.stringify(removedParticipantsBody));
    assert.deepEqual(removedParticipantsBody.participants, []);
    assert.equal(removedParticipantsBody.variables.clientWalletAddress, undefined);
    assert.ok(!removedParticipantsBody.contributors.includes('0x2222222222222222222222222222222222222222'));

    const removedParticipantGetResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}`, {
      headers: { authorization: `Bearer ${participantToken}` },
    });
    assert.equal(removedParticipantGetResponse.status, 403, await removedParticipantGetResponse.text());

    const restoredParticipantsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/participants`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        participants: [{
          variableKey: 'clientWalletAddress',
          firstName: 'Pat',
          lastName: 'Participant',
          email: 'Participant@Example.com',
          walletAddress: '0x2222222222222222222222222222222222222222',
        }],
      }),
    });
    assert.equal(restoredParticipantsResponse.status, 200, await restoredParticipantsResponse.text());

    const nonOwnerUpdateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/values`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${participantToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ values: { effectiveDate: '2027-01-01T00:00:00.000Z' } }),
    });
    assert.equal(nonOwnerUpdateResponse.status, 403, await nonOwnerUpdateResponse.text());

    const invalidParticipantResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/participants`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ participants: [{ variableKey: 'clientWalletAddress', email: 'not-an-email' }] }),
    });
    assert.equal(invalidParticipantResponse.status, 400, await invalidParticipantResponse.text());

    const invalidObserversResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/observers`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ observers: ['bad-observer'] }),
    });
    assert.equal(invalidObserversResponse.status, 400, await invalidObserversResponse.text());

    const observersResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/observers`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ observers: ['observer@example.com'] }),
    });
    const observersBody = await readJsonResponse(observersResponse);
    assert.equal(observersResponse.status, 200, JSON.stringify(observersBody));
    assert.deepEqual(observersBody.observers, ['observer@example.com']);

    const observerToken = tokenFor({
      userId: 'nest-mongo-observer-user',
      email: 'observer@example.com',
      wallet: '0x4444444444444444444444444444444444444444',
    });
    const observerGetResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}`, {
      headers: { authorization: `Bearer ${observerToken}` },
    });
    const observerGetBody = await readJsonResponse(observerGetResponse);
    assert.equal(observerGetResponse.status, 200, JSON.stringify(observerGetBody));
    assert.equal(observerGetBody.id, draftBody.id);

    const listResponse = await fetch(`http://localhost:${port}/agreements-api/agreements?status=Draft`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const listBody = await readJsonResponse(listResponse);
    assert.equal(listResponse.status, 200, JSON.stringify(listBody));
    assert.ok(listBody.some((agreement) => agreement.id === draftBody.id));

    const deployResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/deploy-with-permit`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        signer: '0x1111111111111111111111111111111111111111',
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
      }),
    });
    const deployBody = await readJsonResponse(deployResponse);
    assert.equal(deployResponse.status, 201, JSON.stringify(deployBody));
    assert.equal(deployBody.status, 'Deployed');
    assert.match(deployBody.address, /^0x[0-9a-f]{40}$/);

    const inputResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'nestSmokeInput',
        values: { note: 'hello' },
        signer: '0x1111111111111111111111111111111111111111',
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'3'.repeat(64)}${'4'.repeat(64)}1b`,
      }),
    });
    const inputBody = await readJsonResponse(inputResponse);
    assert.equal(inputResponse.status, 201, JSON.stringify(inputBody));
    assert.equal(inputBody.status, 'PENDING');

    const stateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const stateBody = await readJsonResponse(stateResponse);
    assert.equal(stateResponse.status, 200, JSON.stringify(stateBody));
    assert.equal(stateBody.status, 'Deployed');

    const inputsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}/inputs`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const inputsBody = await readJsonResponse(inputsResponse);
    assert.equal(inputsResponse.status, 200, JSON.stringify(inputsBody));
    assert.ok(inputsBody.some((input) => input.inputId === 'nestSmokeInput'));

    const deployedDeleteResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${draftBody.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(deployedDeleteResponse.status, 409, await deployedDeleteResponse.text());

    const deletableDraftResponse = await fetch(`http://localhost:${port}/agreements-api/agreements`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ templateId: 'did:template:mou-v1', displayName: 'Draft to delete' }),
    });
    const deletableDraftBody = await readJsonResponse(deletableDraftResponse);
    assert.equal(deletableDraftResponse.status, 201, JSON.stringify(deletableDraftBody));

    const nonOwnerDeleteResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deletableDraftBody.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${participantToken}` },
    });
    assert.equal(nonOwnerDeleteResponse.status, 403, await nonOwnerDeleteResponse.text());

    const deleteResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deletableDraftBody.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    const deleteBody = await readJsonResponse(deleteResponse);
    assert.equal(deleteResponse.status, 200, JSON.stringify(deleteBody));
    assert.deepEqual(deleteBody, { ok: true });

    const deletedGetResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deletableDraftBody.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(deletedGetResponse.status, 404, await deletedGetResponse.text());

    const persisted = await mongoClient.db(dbName).collection('template_access').findOne(
      { kind: 'global-default' },
      { projection: { _id: 0 } },
    );
    assert.deepEqual(persisted, {
      kind: 'global-default',
      templateIds: ['did:template:mou-v1'],
    });
    const platformUsers = await mongoClient.db(dbName).collection('platform_users').find({}, { projection: { _id: 0, id: 1 } }).toArray();
    const platformUserIds = new Set(platformUsers.map((user) => user.id));
    assert.equal(platformUsers.length, 3);

    const dynamicIdentities = await mongoClient.db(dbName).collection('user_identities')
      .find({ provider: 'dynamic' }, { projection: { _id: 0, provider: 1, subject: 1, userId: 1 } })
      .toArray();
    const expectedDynamicSubjects = [
      'dynamic:nest-mongo-smoke-user',
      'dynamic:nest-mongo-participant-user',
      'dynamic:nest-mongo-observer-user',
    ];
    assert.deepEqual(dynamicIdentities.map((identity) => identity.subject).sort(), expectedDynamicSubjects.sort());
    assert.equal(new Set(dynamicIdentities.map((identity) => identity.subject)).size, dynamicIdentities.length);
    assert.ok(dynamicIdentities.every((identity) => platformUserIds.has(identity.userId)));
    assert.equal(await mongoClient.db(dbName).collection('user_contacts').countDocuments(), 3);
    const userWallets = await mongoClient.db(dbName).collection('user_wallets')
      .find({}, { projection: { _id: 0, address: 1, userId: 1 } })
      .toArray();
    const expectedAuthenticatedWallets = [
      '0x1111111111111111111111111111111111111111',
      '0x3333333333333333333333333333333333333333',
      '0x4444444444444444444444444444444444444444',
    ];
    const walletAddresses = userWallets.map((wallet) => wallet.address).filter(Boolean);
    for (const address of expectedAuthenticatedWallets) {
      assert.ok(walletAddresses.includes(address), `missing wallet ${address}`);
    }
    assert.equal(new Set(walletAddresses).size, walletAddresses.length);
    assert.ok(userWallets.every((wallet) => platformUserIds.has(wallet.userId)));
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
  }
});

test('Reference app external bridge uses the real API client surface and mirrors/audits deployed execution', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const externalCalls = [];
  let submittedInput = null;
  let inputSubmissionCount = 0;
  let listInputsCalls = 0;
  let failNextStateRead = false;
  const externalServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    externalCalls.push({
      method: req.method,
      url: req.url,
      apiKey: req.headers['x-api-key'],
      body,
    });

    if (body?.metadata?.templateId === 'fail-template') {
      writeJson(res, 400, errorEnvelope('bad_request', 'template rejected by external API', 'req_fake_fail'));
      return;
    }

    if (req.method === 'POST' && req.url === '/v0/agreements/validate-template') {
      writeJson(res, 201, successEnvelope({
        templateId: body?.metadata?.templateId || null,
        participantVariableKeys: ['clientWalletAddress'],
        inputIds: ['submitInvoice'],
        stateIds: ['AWAITING_INPUT', 'COMPLETE'],
        warnings: [],
      }));
      return;
    }

    if (req.method === 'POST' && req.url === '/v0/agreements/validate') {
      writeJson(res, 201, successEnvelope({
        templateId: body?.agreement?.metadata?.templateId || null,
        participantVariableKeys: ['clientWalletAddress'],
        participants: body?.participants || [],
        observers: body?.observers || [],
        variables: {
          ...(body?.initValues || {}),
          clientWalletAddress: body?.participants?.[0]?.walletAddress,
        },
        contributors: [body?.participants?.[0]?.walletAddress].filter(Boolean),
        warnings: [],
      }));
      return;
    }

    if (req.method === 'POST' && req.url === '/v0/agreements/deploy-with-permit') {
      writeJson(res, 201, successEnvelope({
        id: 'external-agreement-1',
        address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        chainId: body?.chainId,
        status: 'Deployed',
        state: 'AWAITING_INPUT',
        variables: {
          ...(body?.initValues || {}),
          clientWalletAddress: body?.participants?.[0]?.walletAddress,
        },
        participants: body?.participants || [],
        observers: body?.observers || [],
        onChain: { owner: body?.signer, source: 'fake-real-api' },
        displayName: body?.displayName,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));
      return;
    }

    if (req.method === 'GET' && req.url === '/v0/agreements/external-agreement-1/state') {
      if (failNextStateRead) {
        failNextStateRead = false;
        writeJson(res, 503, errorEnvelope('service_unavailable', 'state read temporarily unavailable', 'req_state_fail'));
        return;
      }
      writeJson(res, 200, successEnvelope({ status: 'Deployed', state: submittedInput ? 'COMPLETE' : 'AWAITING_INPUT' }));
      return;
    }

    if (req.method === 'GET' && req.url?.startsWith('/v0/agreements/external-agreement-1/inputs?')) {
      listInputsCalls += 1;
      const url = new URL(req.url, 'http://external-api.example.test');
      const cursor = url.searchParams.get('cursor');
      if (url.searchParams.get('userId') !== 'platform-user-bridge') {
        writeJson(res, 400, errorEnvelope('bad_request', 'unexpected userId'));
        return;
      }
      if (!submittedInput) {
        writeJson(res, 200, listEnvelope([]));
        return;
      }
      if (!cursor) {
        writeJson(res, 200, listEnvelope(
          [{ ...submittedInput, _id: `external-input-doc-${listInputsCalls}` }],
          'req_bridge_inputs_1',
          { nextCursor: 'bridge-cursor-2' },
        ));
        return;
      }
      if (cursor === 'bridge-cursor-2') {
        writeJson(res, 200, listEnvelope([{
          ...submittedInput,
          _id: `external-input-doc-follow-up-${listInputsCalls}`,
          inputId: 'confirmPayment',
          txHash: `0x${'7'.repeat(64)}`,
          values: { paymentConfirmed: 'yes' },
          createdAt: '2026-06-02T19:00:00.000Z',
          updatedAt: '2026-06-02T19:00:00.000Z',
        }]));
        return;
      }
      writeJson(res, 400, errorEnvelope('bad_request', `unexpected cursor ${cursor}`));
      return;
    }

    if (req.method === 'POST' && req.url === '/v0/agreements/external-agreement-1/input') {
      inputSubmissionCount += 1;
      submittedInput = {
        _id: `external-input-doc-submit-${inputSubmissionCount}`,
        agreementAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        chainId: 59141,
        inputId: body?.inputId,
        userId: 'platform-user-bridge',
        txHash: `0x${String(inputSubmissionCount).repeat(64)}`,
        payload: '0x',
        values: body?.values || {},
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      writeJson(res, 201, successEnvelope(submittedInput));
      return;
    }

    writeJson(res, 404, { statusCode: 404, message: `No fake external route for ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => externalServer.listen(0, '127.0.0.1', resolve));
  const externalPort = externalServer.address().port;

  const port = 4990 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_external_bridge_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'test',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    SERVICE_AUTH_TOKEN: serviceToken,
    EXTERNAL_API_BASE_URL: `http://127.0.0.1:${externalPort}`,
    EXTERNAL_API_KEY: 'bridge-external-key',
    SHODAI_WEBHOOK_SECRET: 'whsec_bridge',
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForHealth(port, child, () => logs);

    const owner = '0x1111111111111111111111111111111111111111';
    const participant = '0x2222222222222222222222222222222222222222';
    const token = tokenFor({
      userId: 'bridge-user',
      email: 'bridge@example.com',
      wallet: owner,
    });
    const signinResponse = await fetch(`http://localhost:${port}/auth-api/auth/signin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, freshAuth: true }),
    });
    const signinBody = await readJsonResponse(signinResponse);
    assert.equal(signinResponse.status, 200, JSON.stringify(signinBody));

    const agreementJson = {
      metadata: { templateId: 'did:template:bridge-v1' },
      variables: {
        clientWalletAddress: { type: 'address', subtype: 'participant' },
      },
      execution: {
        initialState: 'AWAITING_INPUT',
        inputs: {
          submitInvoice: {},
          issuerGatedInput: { issuer: '${variables.clientWalletAddress}' },
          joinInput: { issuer: '${variables.newPartyWallet}' },
        },
        states: { AWAITING_INPUT: {}, COMPLETE: {} },
      },
    };

    const unauthenticatedValidateTemplateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/direct/validate-template`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(agreementJson),
    });
    assert.equal(unauthenticatedValidateTemplateResponse.status, 401, await unauthenticatedValidateTemplateResponse.text());
    assert.equal(externalCalls.length, 0);

    const unauthenticatedValidateDeploymentResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/direct/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agreement: agreementJson,
        chainId: 59141,
        initValues: { invoiceTotal: '1000' },
        participants: [{ variableKey: 'clientWalletAddress', walletAddress: participant, email: 'client@example.com' }],
        observers: ['observer@example.com'],
      }),
    });
    assert.equal(unauthenticatedValidateDeploymentResponse.status, 401, await unauthenticatedValidateDeploymentResponse.text());
    assert.equal(externalCalls.length, 0);

    const validateTemplateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/direct/validate-template`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(agreementJson),
    });
    const validateTemplateBody = await readJsonResponse(validateTemplateResponse);
    assert.equal(validateTemplateResponse.status, 201, JSON.stringify(validateTemplateBody));
    assert.deepEqual(validateTemplateBody.inputIds, ['submitInvoice']);

    const validateDeploymentResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/direct/validate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        agreement: agreementJson,
        chainId: 59141,
        initValues: { invoiceTotal: '1000' },
        participants: [{ variableKey: 'clientWalletAddress', walletAddress: participant, email: 'client@example.com' }],
        observers: ['observer@example.com'],
      }),
    });
    const validateDeploymentBody = await readJsonResponse(validateDeploymentResponse);
    assert.equal(validateDeploymentResponse.status, 201, JSON.stringify(validateDeploymentBody));
    assert.equal(validateDeploymentBody.variables.clientWalletAddress, participant);

    const now = new Date().toISOString();
    await mongoClient.db(dbName).collection('agreements').insertOne({
      id: 'bridge-draft-1',
      status: 'Draft',
      chainId: 59141,
      displayName: 'Bridge Draft',
      owner,
      contributors: [owner],
      json: agreementJson,
      variables: { invoiceTotal: '1000', clientWalletAddress: participant },
      participants: [{ variableKey: 'clientWalletAddress', walletAddress: participant, email: 'client@example.com', status: 'accepted' }],
      observers: ['observer@example.com'],
      createdAt: now,
      updatedAt: now,
    });
    const deployResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/bridge-draft-1/deploy-with-permit`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
        docUri: 'ipfs://agreement/signed-doc-uri',
        initValues: { invoiceTotal: '2000', signedOnly: 'yes' },
      }),
    });
    const deployBody = await readJsonResponse(deployResponse);
    assert.equal(deployResponse.status, 201, JSON.stringify(deployBody));
    assert.equal(deployBody.externalAgreementId, 'external-agreement-1');
    assert.equal(deployBody.address, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(deployBody.chainId, 59141);
    assert.equal(deployBody.onChainRef, 'eip155:59141:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(deployBody.docUri, 'ipfs://agreement/signed-doc-uri');
    assert.equal(deployBody.state, 'AWAITING_INPUT');
    assert.equal(deployBody.variables.clientWalletAddress, participant);
    assert.equal(deployBody.variables.invoiceTotal, '2000');
    assert.equal(deployBody.variables.signedOnly, 'yes');

    const stateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/bridge-draft-1/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const stateBody = await readJsonResponse(stateResponse);
    assert.equal(stateResponse.status, 200, JSON.stringify(stateBody));
    assert.equal(stateBody.state, 'AWAITING_INPUT');

    const submitResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'submitInvoice',
        values: { invoiceNumber: 'INV-1' },
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'3'.repeat(64)}${'4'.repeat(64)}1b`,
      }),
    });
    const submitBody = await readJsonResponse(submitResponse);
    assert.equal(submitResponse.status, 201, JSON.stringify(submitBody));
    assert.equal(submitBody.status, 'PENDING');

    const inputsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/inputs?userId=platform-user-bridge`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const inputsBody = await readJsonResponse(inputsResponse);
    assert.equal(inputsResponse.status, 200, JSON.stringify(inputsBody));
    assert.deepEqual(inputsBody.map((entry) => entry.inputId), ['submitInvoice', 'confirmPayment']);

    const repeatedInputsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/inputs?userId=platform-user-bridge`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const repeatedInputsBody = await readJsonResponse(repeatedInputsResponse);
    assert.equal(repeatedInputsResponse.status, 200, JSON.stringify(repeatedInputsBody));
    assert.deepEqual(repeatedInputsBody.map((entry) => entry.inputId), ['submitInvoice', 'confirmPayment']);

    const mirroredAgreement = await mongoClient.db(dbName).collection('agreements').findOne(
      { id: 'bridge-draft-1' },
      { projection: { _id: 0 } },
    );
    assert.equal(mirroredAgreement.state, 'COMPLETE');
    assert.equal(mirroredAgreement.lastInputId, 'submitInvoice');
    assert.equal(mirroredAgreement.variables.invoiceNumber, 'INV-1');
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'submitInvoice' }), 1);
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'confirmPayment' }), 1);

    failNextStateRead = true;
    const stateFailureSubmitResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'submitInvoiceAfterStateFailure',
        values: { invoiceNumber: 'INV-STATE-FAIL' },
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'8'.repeat(64)}${'9'.repeat(64)}1b`,
      }),
    });
    const stateFailureSubmitBody = await readJsonResponse(stateFailureSubmitResponse);
    assert.equal(stateFailureSubmitResponse.status, 201, `${JSON.stringify(stateFailureSubmitBody)}\n${logs}`);
    assert.equal(stateFailureSubmitBody.status, 'PENDING');
    assert.equal(
      await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'submitInvoiceAfterStateFailure' }),
      1,
    );

    // When the agreement names an issuer for an input, the permit must be
    // signed by that wallet — not merely by a wallet on the submitting user's
    // account. The rejection happens before any external call, so nothing is
    // added to the externalCalls ledger asserted below.
    const issuerMismatchResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'issuerGatedInput',
        values: {},
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'5'.repeat(64)}${'6'.repeat(64)}1b`,
      }),
    });
    const issuerMismatchBody = await readJsonResponse(issuerMismatchResponse);
    assert.equal(issuerMismatchResponse.status, 403, JSON.stringify(issuerMismatchBody));
    assert.match(issuerMismatchBody.message, new RegExp(participant));
    assert.match(issuerMismatchBody.message, new RegExp(owner));
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'issuerGatedInput' }), 0);

    // Stored variables take precedence over submitted values: the chain
    // checks the issuer against pre-input state, so a submission that
    // reassigns its own issuer variable is still judged by who holds the
    // role now. The rejection must name the stored issuer, not the incoming
    // value.
    const reassignedIssuer = '0x3333333333333333333333333333333333333333';
    const issuerReassignedResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'issuerGatedInput',
        values: { clientWalletAddress: reassignedIssuer },
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'5'.repeat(64)}${'6'.repeat(64)}1b`,
      }),
    });
    const issuerReassignedBody = await readJsonResponse(issuerReassignedResponse);
    assert.equal(issuerReassignedResponse.status, 403, JSON.stringify(issuerReassignedBody));
    assert.match(issuerReassignedBody.message, new RegExp(participant));
    assert.doesNotMatch(issuerReassignedBody.message, new RegExp(reassignedIssuer));
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'issuerGatedInput' }), 0);

    // Submitted values still resolve an issuer variable with NO stored value
    // (a counterparty joining): the gate uses the incoming value rather than
    // deferring blindly to the chain.
    const joinResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${deployBody.address}/input`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        inputId: 'joinInput',
        values: { newPartyWallet: reassignedIssuer },
        signer: owner,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'5'.repeat(64)}${'6'.repeat(64)}1b`,
      }),
    });
    const joinBody = await readJsonResponse(joinResponse);
    assert.equal(joinResponse.status, 403, JSON.stringify(joinBody));
    assert.match(joinBody.message, new RegExp(reassignedIssuer));
    assert.equal(await mongoClient.db(dbName).collection('agreement_inputs').countDocuments({ inputId: 'joinInput' }), 0);

    const failingValidateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/direct/validate-template`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { templateId: 'fail-template' } }),
    });
    const failingValidateBody = await readJsonResponse(failingValidateResponse);
    assert.equal(failingValidateResponse.status, 400, JSON.stringify(failingValidateBody));
    assert.equal(failingValidateBody.message, 'template rejected by external API');

    assert.deepEqual(externalCalls.map((call) => [call.method, call.url]), [
      ['POST', '/v0/agreements/validate-template'],
      ['POST', '/v0/agreements/validate'],
      ['POST', '/v0/agreements/validate'],
      ['POST', '/v0/agreements/deploy-with-permit'],
      ['GET', '/v0/agreements/external-agreement-1/state'],
      ['POST', '/v0/agreements/external-agreement-1/input'],
      ['GET', '/v0/agreements/external-agreement-1/state'],
      ['GET', '/v0/agreements/external-agreement-1/inputs?userId=platform-user-bridge'],
      ['GET', '/v0/agreements/external-agreement-1/inputs?userId=platform-user-bridge&cursor=bridge-cursor-2'],
      ['GET', '/v0/agreements/external-agreement-1/inputs?userId=platform-user-bridge'],
      ['GET', '/v0/agreements/external-agreement-1/inputs?userId=platform-user-bridge&cursor=bridge-cursor-2'],
      ['POST', '/v0/agreements/external-agreement-1/input'],
      ['GET', '/v0/agreements/external-agreement-1/state'],
      ['POST', '/v0/agreements/validate-template'],
    ]);
    assert.equal(
      externalCalls.find((call) => call.url === '/v0/agreements/deploy-with-permit')?.body?.docUri,
      'ipfs://agreement/signed-doc-uri',
    );
    assert.equal(
      externalCalls.find((call) => call.url === '/v0/agreements/deploy-with-permit')?.body?.chainId,
      59141,
    );
    assert.deepEqual(
      externalCalls.find((call) => call.url === '/v0/agreements/deploy-with-permit')?.body?.initValues,
      {
        invoiceTotal: '2000',
        clientWalletAddress: participant,
        signedOnly: 'yes',
      },
    );
    assert.ok(
      externalCalls
        .filter((call) => call.url === '/v0/agreements/validate')
        .every((call) => call.body?.chainId === 59141),
    );
    assert.ok(externalCalls.every((call) => call.apiKey === 'bridge-external-key'));

    const auditEvents = await mongoClient.db(dbName).collection('external_api_events').find(
      {},
      { projection: { _id: 0, operation: 1, ok: 1, error: 1, path: 1, mock: 1, agreementId: 1, externalAgreementId: 1, inputCount: 1, pageCount: 1 } },
    ).sort({ createdAt: 1 }).toArray();
    assert.equal(auditEvents.filter((event) => event.ok === true).length, 10);
    assert.equal(auditEvents.filter((event) => event.error === 'template rejected by external API').length, 1);
    assert.ok(auditEvents.some((event) =>
      event.operation === 'read-state-after-input' &&
      event.agreementId === 'bridge-draft-1' &&
      event.error
    ));
    assert.ok(auditEvents.every((event) => event.mock === false));
    assert.ok(auditEvents.every((event) => !JSON.stringify(event).includes('bridge-external-key')));
    assert.ok(auditEvents.some((event) =>
      event.operation === 'deploy-with-permit' &&
      event.agreementId === 'bridge-draft-1'
    ));
    assert.ok(auditEvents.some((event) =>
      event.operation === 'submit-input' &&
      event.agreementId === 'bridge-draft-1' &&
      event.externalAgreementId === 'external-agreement-1'
    ));
    const listInputAuditEvents = auditEvents.filter((event) => event.operation === 'list-inputs');
    assert.equal(listInputAuditEvents.length, 2);
    assert.ok(listInputAuditEvents.every((event) => event.inputCount === 2 && event.pageCount === 2));
    assert.ok(!logs.includes('MongoServerError'), logs);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
    await new Promise((resolve) => externalServer.close(resolve));
  }
});

test('Reference app scopes deployed agreement lookup and input mirrors by chain', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const sharedAddress = '0xabababababababababababababababababababab';
  const sharedTxHash = `0x${'c'.repeat(64)}`;
  const externalInputsByAgreement = {
    'external-scope-linea': [{
      agreementAddress: sharedAddress,
      chainId: 59141,
      inputId: 'lineaInput',
      userId: 'platform-user-scope',
      txHash: sharedTxHash,
      payload: '0x',
      values: { chain: 'linea' },
      status: 'FINALIZED',
      createdAt: '2026-06-04T10:00:00.000Z',
      updatedAt: '2026-06-04T10:00:00.000Z',
    }],
    'external-scope-base': [{
      agreementAddress: sharedAddress,
      chainId: 84532,
      inputId: 'baseInput',
      userId: 'platform-user-scope',
      txHash: sharedTxHash,
      payload: '0x',
      values: { chain: 'base' },
      status: 'FINALIZED',
      createdAt: '2026-06-04T10:01:00.000Z',
      updatedAt: '2026-06-04T10:01:00.000Z',
    }],
  };
  const externalStatesByAgreement = {
    'external-scope-linea': 'LINEA_READY',
    'external-scope-base': 'BASE_READY',
  };
  const externalServer = createServer(async (req, res) => {
    const stateMatch = req.url?.match(/^\/v0\/agreements\/([^/?]+)\/state$/);
    if (req.method === 'GET' && stateMatch) {
      const externalAgreementId = decodeURIComponent(stateMatch[1]);
      writeJson(res, 200, successEnvelope({
        status: 'Deployed',
        state: externalStatesByAgreement[externalAgreementId] || 'UNKNOWN',
      }));
      return;
    }

    const inputsMatch = req.url?.match(/^\/v0\/agreements\/([^/?]+)\/inputs(?:\?.*)?$/);
    if (req.method === 'GET' && inputsMatch) {
      const externalAgreementId = decodeURIComponent(inputsMatch[1]);
      writeJson(res, 200, listEnvelope(externalInputsByAgreement[externalAgreementId] || []));
      return;
    }

    writeJson(res, 404, { statusCode: 404, message: `No fake external route for ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => externalServer.listen(0, '127.0.0.1', resolve));
  const externalPort = externalServer.address().port;

  const port = 5090 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_scoped_lookup_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'test',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    SERVICE_AUTH_TOKEN: serviceToken,
    EXTERNAL_API_BASE_URL: `http://127.0.0.1:${externalPort}`,
    EXTERNAL_API_KEY: 'scoped-lookup-external-key',
    SHODAI_WEBHOOK_SECRET: 'whsec_scoped_lookup',
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForHealth(port, child, () => logs);
    const db = mongoClient.db(dbName);
    const owner = '0x1111111111111111111111111111111111111111';
    const token = tokenFor({
      userId: 'scope-user',
      email: 'scope@example.com',
      wallet: owner,
    });
    const now = new Date().toISOString();
    await db.collection('agreements').insertMany([
      {
        id: 'local-linea-agreement',
        externalAgreementId: 'external-scope-linea',
        address: sharedAddress,
        onChainRef: `eip155:59141:${sharedAddress}`,
        status: 'Deployed',
        chainId: 59141,
        displayName: 'Linea scoped agreement',
        owner,
        contributors: [owner],
        json: { metadata: { templateId: 'did:template:scope-v1' }, execution: { initialState: 'LINEA_READY' } },
        variables: {},
        participants: [],
        observers: [],
        state: 'LOCAL_LINEA',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'local-base-agreement',
        externalAgreementId: 'external-scope-base',
        address: sharedAddress,
        onChainRef: `eip155:84532:${sharedAddress}`,
        status: 'Deployed',
        chainId: 84532,
        displayName: 'Base scoped agreement',
        owner,
        contributors: [owner],
        json: { metadata: { templateId: 'did:template:scope-v1' }, execution: { initialState: 'BASE_READY' } },
        variables: {},
        participants: [],
        observers: [],
        state: 'LOCAL_BASE',
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const ambiguousStateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${sharedAddress}/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const ambiguousStateBody = await readJsonResponse(ambiguousStateResponse);
    assert.equal(ambiguousStateResponse.status, 400, JSON.stringify(ambiguousStateBody));
    assert.match(ambiguousStateBody.message, /matches multiple chains/);

    const rawScopedStateResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${sharedAddress}/state?chainId=84532`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const rawScopedStateBody = await readJsonResponse(rawScopedStateResponse);
    assert.equal(rawScopedStateResponse.status, 200, JSON.stringify(rawScopedStateBody));
    assert.equal(rawScopedStateBody.state, 'BASE_READY');

    const caipInputsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/${encodeURIComponent(`eip155:59141:${sharedAddress}`)}/inputs?userId=platform-user-scope`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const caipInputsBody = await readJsonResponse(caipInputsResponse);
    assert.equal(caipInputsResponse.status, 200, JSON.stringify(caipInputsBody));
    assert.deepEqual(caipInputsBody.map((entry) => [entry.inputId, entry.chainId]), [['lineaInput', 59141]]);

    const localInputsResponse = await fetch(`http://localhost:${port}/agreements-api/agreements/local-base-agreement/inputs?userId=platform-user-scope`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const localInputsBody = await readJsonResponse(localInputsResponse);
    assert.equal(localInputsResponse.status, 200, JSON.stringify(localInputsBody));
    assert.deepEqual(localInputsBody.map((entry) => [entry.inputId, entry.chainId]), [['baseInput', 84532]]);

    const mirroredInputs = await db.collection('agreement_inputs').find(
      { txHash: sharedTxHash },
      { projection: { _id: 0, agreementId: 1, chainId: 1, agreementAddress: 1, txHash: 1, inputId: 1 } },
    ).sort({ chainId: 1 }).toArray();
    assert.deepEqual(mirroredInputs, [
      {
        agreementId: 'local-linea-agreement',
        agreementAddress: sharedAddress,
        chainId: 59141,
        inputId: 'lineaInput',
        txHash: sharedTxHash,
      },
      {
        agreementId: 'local-base-agreement',
        agreementAddress: sharedAddress,
        chainId: 84532,
        inputId: 'baseInput',
        txHash: sharedTxHash,
      },
    ]);
    assert.ok(!logs.includes('MongoServerError'), logs);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
    await new Promise((resolve) => externalServer.close(resolve));
  }
});

test('Webhook receiver verifies deliveries, retries recoverable events, and reconciles full input history', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const webhookSecret = 'whsec_webhook_receiver_test';
  const externalCalls = [];
  let failedAgreementReadAttempts = 0;
  const externalRecords = {
    'external-agreement-webhook-1': {
      id: 'external-agreement-webhook-1',
      address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      state: 'ACCEPTED',
      displayName: 'Webhook Reconciled Agreement',
      variables: { scope: 'Validate webhook reconciliation' },
      observers: ['observer@example.com'],
      onChain: { source: 'fake-webhook-api' },
    },
    'external-agreement-deploy-1': {
      id: 'external-agreement-deploy-1',
      address: '0xbabababababababababababababababababababa',
      state: 'PENDING_ACCEPTANCE',
      displayName: 'Webhook Deploy Agreement',
      variables: { scope: 'Deploy transition reconciliation' },
      observers: ['deploy-observer@example.com'],
      onChain: { source: 'fake-deploy-api' },
    },
    'external-agreement-race-1': {
      id: 'external-agreement-race-1',
      address: '0xcccccccccccccccccccccccccccccccccccccccc',
      state: 'ACCEPTED',
      displayName: 'Webhook Race Agreement',
      variables: { scope: 'Race retry reconciliation' },
      observers: ['race-observer@example.com'],
      onChain: { source: 'fake-race-api' },
    },
    'external-agreement-fail-1': {
      id: 'external-agreement-fail-1',
      address: '0xdddddddddddddddddddddddddddddddddddddddd',
      state: 'ACCEPTED',
      displayName: 'Webhook Failed Retry Agreement',
      variables: { scope: 'Failed retry reconciliation' },
      observers: ['fail-observer@example.com'],
      onChain: { source: 'fake-fail-api' },
    },
    'external-agreement-dead-1': {
      id: 'external-agreement-dead-1',
      address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      state: 'ACCEPTED',
      displayName: 'Webhook Dead Letter Agreement',
      variables: { scope: 'Dead letter reconciliation' },
      observers: ['dead-observer@example.com'],
      onChain: { source: 'fake-dead-api' },
    },
  };
  const externalInputsByAgreement = {
    'external-agreement-webhook-1': [
      {
        _id: 'external-input-doc-webhook-party-b',
        agreementAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        chainId: 59141,
        inputId: 'partyBSignature',
        userId: 'platform-user-webhook',
        txHash: `0x${'6'.repeat(64)}`,
        payload: '0x',
        values: { partyBSignature: 'Webhook reconciled party B signature' },
        status: 'FINALIZED',
        createdAt: '2026-06-02T18:01:00.000Z',
        updatedAt: '2026-06-02T18:01:00.000Z',
      },
      {
        _id: 'external-input-doc-webhook-final',
        agreementAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        chainId: 59141,
        inputId: 'acceptFinal',
        userId: 'platform-user-webhook',
        txHash: `0x${'8'.repeat(64)}`,
        payload: '0x',
        values: { finalSignature: 'Webhook reconciled final signature' },
        status: 'FINALIZED',
        createdAt: '2026-06-02T18:02:00.000Z',
        updatedAt: '2026-06-02T18:02:00.000Z',
      },
    ],
    'external-agreement-race-1': [{
      _id: 'external-input-doc-race',
      agreementAddress: '0xcccccccccccccccccccccccccccccccccccccccc',
      chainId: 59141,
      inputId: 'raceAccept',
      userId: 'platform-user-race',
      txHash: `0x${'9'.repeat(64)}`,
      payload: '0x',
      values: { raceAccepted: true },
      status: 'FINALIZED',
      createdAt: '2026-06-02T18:03:00.000Z',
      updatedAt: '2026-06-02T18:03:00.000Z',
    }],
    'external-agreement-fail-1': [{
      _id: 'external-input-doc-fail',
      agreementAddress: '0xdddddddddddddddddddddddddddddddddddddddd',
      chainId: 59141,
      inputId: 'failAccept',
      userId: 'platform-user-fail',
      txHash: `0x${'a'.repeat(64)}`,
      payload: '0x',
      values: { failRecovered: true },
      status: 'FINALIZED',
      createdAt: '2026-06-02T18:04:00.000Z',
      updatedAt: '2026-06-02T18:04:00.000Z',
    }],
    'external-agreement-dead-1': [{
      _id: 'external-input-doc-dead',
      agreementAddress: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      chainId: 59141,
      inputId: 'deadAccept',
      userId: 'platform-user-dead',
      txHash: `0x${'b'.repeat(64)}`,
      payload: '0x',
      values: { deadRecovered: true },
      status: 'FINALIZED',
      createdAt: '2026-06-02T18:05:00.000Z',
      updatedAt: '2026-06-02T18:05:00.000Z',
    }],
  };
  const externalServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    externalCalls.push({
      method: req.method,
      url: req.url,
      apiKey: req.headers['x-api-key'],
    });

    const agreementMatch = req.url?.match(/^\/v0\/agreements\/([^/?]+)$/);
    if (req.method === 'GET' && agreementMatch) {
      const externalAgreementId = decodeURIComponent(agreementMatch[1]);
      if (externalAgreementId === 'external-agreement-fail-1' && failedAgreementReadAttempts === 0) {
        failedAgreementReadAttempts += 1;
        writeJson(res, 503, errorEnvelope('temporary_failure', 'temporary external outage'));
        return;
      }
      if (externalAgreementId === 'external-agreement-dead-1') {
        writeJson(res, 503, errorEnvelope('permanent_test_failure', 'persistent external outage'));
        return;
      }
      const record = externalRecords[externalAgreementId];
      if (!record) {
        writeJson(res, 404, { statusCode: 404, message: `No fake external agreement ${externalAgreementId}` });
        return;
      }
      writeJson(res, 200, successEnvelope({
        id: record.id,
        address: record.address,
        chainId: 59141,
        status: 'Deployed',
        state: record.state,
        variables: record.variables,
        participants: [{ variableKey: 'clientWalletAddress', walletAddress: '0x2222222222222222222222222222222222222222', email: 'client@example.com' }],
        observers: record.observers,
        onChain: record.onChain,
        displayName: record.displayName,
        createdAt: '2026-06-02T18:00:00.000Z',
        updatedAt: '2026-06-02T18:02:00.000Z',
      }));
      return;
    }

    const stateMatch = req.url?.match(/^\/v0\/agreements\/([^/?]+)\/state$/);
    if (req.method === 'GET' && stateMatch) {
      const externalAgreementId = decodeURIComponent(stateMatch[1]);
      const record = externalRecords[externalAgreementId];
      writeJson(res, 200, successEnvelope({ status: 'Deployed', state: record?.state || 'ACCEPTED' }));
      return;
    }

    const inputsMatch = req.url?.match(/^\/v0\/agreements\/([^/?]+)\/inputs(?:\?.*)?$/);
    if (req.method === 'GET' && inputsMatch) {
      const externalAgreementId = decodeURIComponent(inputsMatch[1]);
      const url = new URL(req.url, 'http://external-api.example.test');
      const cursor = url.searchParams.get('cursor');
      const inputs = externalInputsByAgreement[externalAgreementId] || [];
      const nextCursor = inputs.length > 1 ? `${externalAgreementId}-cursor-2` : null;
      if (!cursor) {
        writeJson(res, 200, listEnvelope(inputs.slice(0, 1), `req_inputs_${externalAgreementId}_1`, { nextCursor }));
        return;
      }
      if (cursor === nextCursor) {
        writeJson(res, 200, listEnvelope(inputs.slice(1), `req_inputs_${externalAgreementId}_2`));
        return;
      }
      writeJson(res, 400, errorEnvelope('bad_request', `unexpected cursor ${cursor}`));
      return;
    }

    writeJson(res, 404, { statusCode: 404, message: `No fake external route for ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => externalServer.listen(0, '127.0.0.1', resolve));
  const externalPort = externalServer.address().port;

  const port = 5190 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_webhook_receiver_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'test',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    SERVICE_AUTH_TOKEN: serviceToken,
    EXTERNAL_API_BASE_URL: `http://127.0.0.1:${externalPort}`,
    EXTERNAL_API_KEY: 'webhook-external-key',
    SHODAI_WEBHOOK_SECRET: webhookSecret,
    SHODAI_WEBHOOK_PROCESSOR_INTERVAL_MS: '50',
    SHODAI_WEBHOOK_PROCESSOR_MAX_ATTEMPTS: '2',
    SHODAI_WEBHOOK_PROCESSOR_RETRY_BASE_MS: '500',
    SHODAI_WEBHOOK_PROCESSOR_RETRY_MAX_MS: '500',
    SHODAI_WEBHOOK_PROCESSOR_LEASE_SECONDS: '1',
  });

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForHealth(port, child, () => logs);
    const db = mongoClient.db(dbName);

    await insertWebhookAgreement(db, {
      id: 'webhook-local-1',
      externalAgreementId: 'external-agreement-webhook-1',
      address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      displayName: 'Webhook Local Agreement',
      variables: { scope: 'Before webhook' },
    });

    const acceptedEvent = transitionEvent({
      id: 'evt_webhook_reconcile_1',
      agreementId: 'external-agreement-webhook-1',
      agreementName: 'Webhook Reconciled Agreement',
      createdAt: '2026-06-02T18:02:00.000Z',
      fromState: 'PENDING_ACCEPTANCE',
      toState: 'ACCEPTED',
      inputId: 'acceptFinal',
    });
    const acceptedResponse = await sendWebhookEvent(port, acceptedEvent, webhookSecret);
    assert.equal(acceptedResponse.status, 204, await acceptedResponse.text());
    const queuedDuplicateResponse = await sendWebhookEvent(port, acceptedEvent, webhookSecret);
    assert.equal(queuedDuplicateResponse.status, 204, await queuedDuplicateResponse.text());

    const processedEvent = await waitForWebhookEvent(db, acceptedEvent.id, (event) => event.status === 'processed', {
      projection: { _id: 0, status: 1, processedAction: 1, reconciliation: 1, duplicateDeliveryCount: 1, attemptCount: 1 },
    });
    assert.deepEqual(processedEvent, {
      status: 'processed',
      processedAction: 'reconciled_agreement_mirror',
      duplicateDeliveryCount: 1,
      attemptCount: 1,
      reconciliation: {
        state: 'ACCEPTED',
        inputCount: 2,
        inputPageCount: 2,
        latestInputId: 'acceptFinal',
      },
    });

    const reconciledAgreement = await db.collection('agreements').findOne(
      { id: 'webhook-local-1' },
      { projection: { _id: 0 } },
    );
    assert.equal(reconciledAgreement.state, 'ACCEPTED');
    assert.equal(reconciledAgreement.lastWebhookEventId, acceptedEvent.id);
    assert.equal(reconciledAgreement.lastWebhookEventAt, acceptedEvent.createdAt);
    assert.equal(reconciledAgreement.lastInputId, 'acceptFinal');
    assert.equal(reconciledAgreement.lastInputAt, '2026-06-02T18:02:00.000Z');
    assert.equal(reconciledAgreement.variables.scope, 'Validate webhook reconciliation');
    assert.equal(reconciledAgreement.variables.partyBSignature, 'Webhook reconciled party B signature');
    assert.equal(reconciledAgreement.variables.finalSignature, 'Webhook reconciled final signature');
    assert.equal(reconciledAgreement.onChain.source, 'fake-webhook-api');
    assert.deepEqual(reconciledAgreement.observers, ['observer@example.com']);
    assert.equal(await db.collection('agreement_inputs').countDocuments({ agreementId: 'webhook-local-1' }), 2);
    assert.deepEqual(externalCalls.map((call) => [call.method, call.url]), [
      ['GET', '/v0/agreements/external-agreement-webhook-1'],
      ['GET', '/v0/agreements/external-agreement-webhook-1/state'],
      ['GET', '/v0/agreements/external-agreement-webhook-1/inputs'],
      ['GET', '/v0/agreements/external-agreement-webhook-1/inputs?cursor=external-agreement-webhook-1-cursor-2'],
    ]);
    assert.ok(externalCalls.every((call) => call.apiKey === 'webhook-external-key'));
    const callsAfterAccepted = externalCalls.length;

    const duplicateResponse = await sendWebhookEvent(port, acceptedEvent, webhookSecret);
    assert.equal(duplicateResponse.status, 204, await duplicateResponse.text());
    const duplicateEvent = await db.collection('webhook_events').findOne(
      { eventId: acceptedEvent.id },
      { projection: { _id: 0, status: 1, duplicateDeliveryCount: 1 } },
    );
    assert.deepEqual(duplicateEvent, {
      status: 'processed',
      duplicateDeliveryCount: 2,
    });
    assert.equal(externalCalls.length, callsAfterAccepted);

    const staleEvent = {
      ...acceptedEvent,
      id: 'evt_webhook_stale_1',
      createdAt: '2026-06-02T18:00:00.000Z',
      data: {
        ...acceptedEvent.data,
        fromState: 'PENDING_PARTY_B_SIGNATURE',
        toState: 'PENDING_ACCEPTANCE',
        inputId: 'partyBSignature',
      },
    };
    const staleResponse = await sendWebhookEvent(port, staleEvent, webhookSecret);
    assert.equal(staleResponse.status, 204, await staleResponse.text());
    const staleStoredEvent = await waitForWebhookEvent(db, staleEvent.id, (event) => event.status === 'ignored', {
      projection: { _id: 0, status: 1, ignoredReason: 1 },
    });
    assert.deepEqual(staleStoredEvent, {
      status: 'ignored',
      ignoredReason: 'stale_delivery',
    });
    const afterStaleAgreement = await db.collection('agreements').findOne(
      { id: 'webhook-local-1' },
      { projection: { _id: 0, state: 1, lastWebhookEventId: 1 } },
    );
    assert.deepEqual(afterStaleAgreement, {
      state: 'ACCEPTED',
      lastWebhookEventId: acceptedEvent.id,
    });
    assert.equal(externalCalls.length, callsAfterAccepted);
    const staleDuplicateResponse = await sendWebhookEvent(port, staleEvent, webhookSecret);
    assert.equal(staleDuplicateResponse.status, 204, await staleDuplicateResponse.text());
    const staleDuplicateEvent = await db.collection('webhook_events').findOne(
      { eventId: staleEvent.id },
      { projection: { _id: 0, status: 1, ignoredReason: 1, duplicateDeliveryCount: 1 } },
    );
    assert.deepEqual(staleDuplicateEvent, {
      status: 'ignored',
      ignoredReason: 'stale_delivery',
      duplicateDeliveryCount: 1,
    });
    assert.equal(externalCalls.length, callsAfterAccepted);

    await insertWebhookAgreement(db, {
      id: 'webhook-deploy-local-1',
      externalAgreementId: 'external-agreement-deploy-1',
      address: '0xbabababababababababababababababababababa',
      displayName: 'Webhook Deploy Local Agreement',
      variables: { scope: 'Before deploy webhook' },
    });
    const deployEvent = transitionEvent({
      id: 'evt_webhook_deploy_1',
      agreementId: 'external-agreement-deploy-1',
      agreementName: 'Webhook Deploy Agreement',
      createdAt: '2026-06-02T18:02:30.000Z',
      fromState: '',
      toState: 'PENDING_ACCEPTANCE',
      inputId: '__deploy',
    });
    const callsBeforeDeploy = externalCalls.length;
    const deployResponse = await sendWebhookEvent(port, deployEvent, webhookSecret);
    assert.equal(deployResponse.status, 204, await deployResponse.text());
    const deployStoredEvent = await waitForWebhookEvent(db, deployEvent.id, (event) => event.status === 'processed', {
      projection: { _id: 0, status: 1, processedAction: 1, reconciliation: 1, attemptCount: 1 },
    });
    assert.deepEqual(deployStoredEvent, {
      status: 'processed',
      processedAction: 'reconciled_agreement_mirror',
      attemptCount: 1,
      reconciliation: {
        state: 'PENDING_ACCEPTANCE',
        inputCount: 0,
        inputPageCount: 1,
        latestInputId: null,
      },
    });
    const deployAgreement = await db.collection('agreements').findOne(
      { id: 'webhook-deploy-local-1' },
      { projection: { _id: 0, state: 1, lastInputId: 1, lastInputAt: 1, lastWebhookEventId: 1 } },
    );
    assert.equal(deployAgreement.state, 'PENDING_ACCEPTANCE');
    assert.equal(deployAgreement.lastWebhookEventId, deployEvent.id);
    assert.equal(deployAgreement.lastInputId, undefined);
    assert.equal(deployAgreement.lastInputAt, undefined);
    assert.deepEqual(externalCalls.slice(callsBeforeDeploy).map((call) => [call.method, call.url]), [
      ['GET', '/v0/agreements/external-agreement-deploy-1'],
      ['GET', '/v0/agreements/external-agreement-deploy-1/state'],
      ['GET', '/v0/agreements/external-agreement-deploy-1/inputs'],
    ]);
    const callsAfterDeploy = externalCalls.length;

    const raceEvent = transitionEvent({
      id: 'evt_webhook_race_1',
      agreementId: 'external-agreement-race-1',
      agreementName: 'Webhook Race Agreement',
      createdAt: '2026-06-02T18:03:00.000Z',
      fromState: 'PENDING_ACCEPTANCE',
      toState: 'ACCEPTED',
      inputId: 'raceAccept',
    });
    const raceMissingResponse = await sendWebhookEvent(port, raceEvent, webhookSecret);
    assert.equal(raceMissingResponse.status, 204, await raceMissingResponse.text());
    const raceMissingEvent = await waitForWebhookEvent(db, raceEvent.id, (event) => event.status === 'retry_scheduled', {
      projection: { _id: 0, status: 1, retryReason: 1, attemptCount: 1, nextAttemptAt: 1 },
    });
    assert.equal(raceMissingEvent.status, 'retry_scheduled');
    assert.equal(raceMissingEvent.retryReason, 'agreement_not_found');
    assert.equal(raceMissingEvent.attemptCount, 1);
    assert.ok(raceMissingEvent.nextAttemptAt);
    assert.equal(externalCalls.length, callsAfterDeploy);

    await insertWebhookAgreement(db, {
      id: 'webhook-race-local-1',
      externalAgreementId: 'external-agreement-race-1',
      address: '0xcccccccccccccccccccccccccccccccccccccccc',
      displayName: 'Webhook Race Local Agreement',
      variables: { scope: 'Before race webhook' },
    });
    const raceRetryEvent = await waitForWebhookEvent(db, raceEvent.id, (event) => event.status === 'processed', {
      projection: { _id: 0, status: 1, retryReason: 1, duplicateDeliveryCount: 1, attemptCount: 1, reconciliation: 1 },
    });
    assert.equal(raceRetryEvent.status, 'processed');
    assert.equal(raceRetryEvent.retryReason, undefined);
    assert.equal(raceRetryEvent.duplicateDeliveryCount, 0);
    assert.equal(raceRetryEvent.attemptCount, 2);
    assert.equal(raceRetryEvent.reconciliation.inputCount, 1);
    const raceAgreement = await db.collection('agreements').findOne(
      { id: 'webhook-race-local-1' },
      { projection: { _id: 0, state: 1, variables: 1, lastWebhookEventId: 1 } },
    );
    assert.equal(raceAgreement.state, 'ACCEPTED');
    assert.equal(raceAgreement.variables.raceAccepted, true);
    assert.equal(raceAgreement.lastWebhookEventId, raceEvent.id);

    await insertWebhookAgreement(db, {
      id: 'webhook-fail-local-1',
      externalAgreementId: 'external-agreement-fail-1',
      address: '0xdddddddddddddddddddddddddddddddddddddddd',
      displayName: 'Webhook Failed Retry Local Agreement',
      variables: { scope: 'Before failed webhook' },
    });
    const failedEvent = transitionEvent({
      id: 'evt_webhook_failed_retry_1',
      agreementId: 'external-agreement-fail-1',
      agreementName: 'Webhook Failed Retry Agreement',
      createdAt: '2026-06-02T18:04:00.000Z',
      fromState: 'PENDING_ACCEPTANCE',
      toState: 'ACCEPTED',
      inputId: 'failAccept',
    });
    const failedFirstResponse = await sendWebhookEvent(port, failedEvent, webhookSecret);
    assert.equal(failedFirstResponse.status, 204, await failedFirstResponse.text());
    const failedStoredEvent = await waitForWebhookEvent(db, failedEvent.id, (event) => event.status === 'retry_scheduled', {
      projection: { _id: 0, status: 1, retryReason: 1, error: 1, attemptCount: 1 },
    });
    assert.equal(failedStoredEvent.status, 'retry_scheduled');
    assert.equal(failedStoredEvent.retryReason, 'reconciliation_failed');
    assert.equal(failedStoredEvent.attemptCount, 1);
    assert.match(failedStoredEvent.error, /temporary external outage/);

    const failedRetryEvent = await waitForWebhookEvent(db, failedEvent.id, (event) => event.status === 'processed', {
      projection: { _id: 0, status: 1, error: 1, duplicateDeliveryCount: 1, attemptCount: 1, reconciliation: 1 },
    });
    assert.equal(failedRetryEvent.status, 'processed');
    assert.equal(failedRetryEvent.error, undefined);
    assert.equal(failedRetryEvent.duplicateDeliveryCount, 0);
    assert.equal(failedRetryEvent.attemptCount, 2);
    assert.equal(failedRetryEvent.reconciliation.inputCount, 1);
    const failedAgreement = await db.collection('agreements').findOne(
      { id: 'webhook-fail-local-1' },
      { projection: { _id: 0, state: 1, variables: 1, lastWebhookEventId: 1 } },
    );
    assert.equal(failedAgreement.state, 'ACCEPTED');
    assert.equal(failedAgreement.variables.failRecovered, true);
    assert.equal(failedAgreement.lastWebhookEventId, failedEvent.id);

    await insertWebhookAgreement(db, {
      id: 'webhook-dead-local-1',
      externalAgreementId: 'external-agreement-dead-1',
      address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      displayName: 'Webhook Dead Letter Local Agreement',
      variables: { scope: 'Before dead letter webhook' },
    });
    const deadEvent = transitionEvent({
      id: 'evt_webhook_dead_letter_1',
      agreementId: 'external-agreement-dead-1',
      agreementName: 'Webhook Dead Letter Agreement',
      createdAt: '2026-06-02T18:05:00.000Z',
      fromState: 'PENDING_ACCEPTANCE',
      toState: 'ACCEPTED',
      inputId: 'deadAccept',
    });
    const deadResponse = await sendWebhookEvent(port, deadEvent, webhookSecret);
    assert.equal(deadResponse.status, 204, await deadResponse.text());
    const deadStoredEvent = await waitForWebhookEvent(db, deadEvent.id, (event) => event.status === 'dead_letter', {
      projection: { _id: 0, status: 1, deadLetterReason: 1, error: 1, attemptCount: 1, maxAttempts: 1 },
      timeoutMs: 5000,
    });
    assert.equal(deadStoredEvent.status, 'dead_letter');
    assert.equal(deadStoredEvent.deadLetterReason, 'reconciliation_failed');
    assert.equal(deadStoredEvent.attemptCount, 2);
    assert.equal(deadStoredEvent.maxAttempts, 2);
    assert.match(deadStoredEvent.error, /persistent external outage/);

    const sharedWebhookAddress = '0xfafafafafafafafafafafafafafafafafafafafa';
    await insertWebhookAgreement(db, {
      id: 'webhook-ambiguous-linea-local-1',
      address: sharedWebhookAddress,
      chainId: 59141,
      displayName: 'Webhook Ambiguous Linea Local Agreement',
      variables: { scope: 'Ambiguous webhook Linea' },
    });
    await insertWebhookAgreement(db, {
      id: 'webhook-ambiguous-base-local-1',
      address: sharedWebhookAddress,
      chainId: 84532,
      displayName: 'Webhook Ambiguous Base Local Agreement',
      variables: { scope: 'Ambiguous webhook Base' },
    });
    const ambiguousAddressEvent = transitionEvent({
      id: 'evt_webhook_ambiguous_address_1',
      agreementId: sharedWebhookAddress,
      agreementName: 'Webhook Ambiguous Address Agreement',
      createdAt: '2026-06-02T18:06:00.000Z',
      fromState: 'PENDING_ACCEPTANCE',
      toState: 'ACCEPTED',
      inputId: 'ambiguousAccept',
    });
    const ambiguousAddressResponse = await sendWebhookEvent(port, ambiguousAddressEvent, webhookSecret);
    assert.equal(ambiguousAddressResponse.status, 204, await ambiguousAddressResponse.text());
    const ambiguousAddressStoredEvent = await waitForWebhookEvent(db, ambiguousAddressEvent.id, (event) => event.status === 'dead_letter', {
      projection: { _id: 0, status: 1, deadLetterReason: 1, error: 1, attemptCount: 1 },
      timeoutMs: 5000,
    });
    assert.deepEqual(ambiguousAddressStoredEvent, {
      status: 'dead_letter',
      deadLetterReason: 'ambiguous_agreement_lookup',
      error: 'Webhook agreement identifier matches multiple local chains',
      attemptCount: 1,
    });

    const acceptedRawBody = JSON.stringify(acceptedEvent);
    const invalidResponse = await fetch(`http://localhost:${port}/shodai/webhooks`, {
      method: 'POST',
      headers: {
        ...webhookHeaders(acceptedRawBody, 'evt_bad_signature', webhookSecret),
        'x-shodai-webhook-signature': 'sha256=bad',
      },
      body: acceptedRawBody,
    });
    assert.equal(invalidResponse.status, 400, await invalidResponse.text());
    assert.equal(await db.collection('webhook_events').countDocuments({ eventId: 'evt_bad_signature' }), 0);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
    await new Promise((resolve) => externalServer.close(resolve));
  }
});

test('Sign-in survives a new Dynamic signing key: the key set is fetched again, at most once a minute', async (t) => {
  const jose = require('jose');
  const { AuthService } = requireBackendSource('auth/auth.service.ts');
  const environmentId = 'env-under-test';
  const newKey = async (kid) => {
    const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
    return { kid, privateKey, jwk: { ...(await jose.exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } };
  };
  const signedBy = (key, issuer = `app.dynamicauth.com/${environmentId}`) => new jose.SignJWT({ email: 'person@example.com', verified_credentials: [] })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setSubject('dynamic-user-1')
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key.privateKey);
  const [first, second, never] = await Promise.all([newKey('key-1'), newKey('key-2'), newKey('key-3')]);

  let published = [first];
  let fetchFails = false;
  let fetches = 0;
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetches += 1;
    assert.equal(String(url), `https://app.dynamic.xyz/api/v0/sdk/${environmentId}/.well-known/jwks`);
    return fetchFails
      ? { ok: false, status: 503, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => ({ keys: published.map((key) => key.jwk) }) };
  });
  const service = new AuthService({ dynamicEnvironmentId: environmentId, nodeEnv: 'production' });
  const refused = (promise) => assert.rejects(promise, /Invalid Dynamic token/);

  // A key the backend already holds: one fetch, on first use.
  assert.equal((await service.validateDynamicToken(await signedBy(first))).userId, 'dynamic-user-1');
  assert.equal(fetches, 1);

  // A failure for another reason fetches nothing.
  await refused(service.validateDynamicToken(await signedBy(first, 'app.dynamicauth.com/another-environment')));
  await refused(service.validateDynamicToken(await signedBy({ ...never, kid: first.kid })));
  assert.equal(fetches, 1);

  // A key that is not published: one more fetch, the token is refused, and no further fetch within a minute.
  await refused(service.validateDynamicToken(await signedBy(second)));
  assert.equal(fetches, 2);
  now += 59_000;
  await refused(service.validateDynamicToken(await signedBy(second)));
  await refused(service.validateDynamicToken(await signedBy(never)));
  assert.equal(fetches, 2);

  // A failed fetch keeps the keys already held.
  now += 60_000;
  fetchFails = true;
  await refused(service.validateDynamicToken(await signedBy(second)));
  assert.equal(fetches, 3);
  assert.equal((await service.validateDynamicToken(await signedBy(first))).email, 'person@example.com');

  // Dynamic now signs with the second key: tokens that arrive together share one fetch and are accepted.
  now += 60_000;
  fetchFails = false;
  published = [first, second];
  const users = await Promise.all((await Promise.all([signedBy(second), signedBy(second), signedBy(second)]))
    .map((token) => service.validateDynamicToken(token)));
  assert.deepEqual(users.map((user) => user.userId), ['dynamic-user-1', 'dynamic-user-1', 'dynamic-user-1']);
  assert.equal(fetches, 4);

  // The refreshed set is kept.
  await service.validateDynamicToken(await signedBy(second));
  await service.validateDynamicToken(await signedBy(first));
  assert.equal(fetches, 4);
});

test('A supplied draft request is refused with every problem listed', async () => {
  const { parseSuppliedDraftRequest } = requireBackendSource('agreements/supplied-draft.ts');

  assert.throws(() => parseSuppliedDraftRequest(null), /the request body must be a JSON object/);
  assert.throws(
    () => parseSuppliedDraftRequest({
      ownerEmail: 'not-an-email',
      ownerWalletAddress: '0x1234',
      agreement: { metadata: {} },
      notificationTemplate: {
        rules: [
          { id: 'a', trigger: { type: 'onTransition' }, recipients: ['*'], notification: { subject: 'S', body: 'B' } },
          { id: 'a', trigger: {}, recipients: 'everyone', notification: { subject: 1 } },
          'not a rule',
        ],
      },
      initValues: [],
      docUri: 7,
    }),
    (error) => {
      assert.equal(error.getStatus(), 400);
      for (const expected of [
        /ownerEmail must be the email address/,
        /ownerWalletAddress must be a wallet address/,
        /chainId is required/,
        /agreement\.execution is missing/,
        /agreement\.metadata\.templateId is required/,
        /rules\[1\]\.id repeats "a"/,
        /rules\[1\]\.trigger must be an object with a type/,
        /rules\[1\]\.recipients must be a list of strings/,
        /rules\[1\]\.notification\.subject must be a string/,
        /rules\[1\]\.notification\.body must be a string/,
        /rules\[2\] must be an object/,
        /initValues must be an object/,
        /docUri must be a string/,
      ]) {
        assert.match(error.message, expected);
      }
      return true;
    },
  );
  assert.throws(
    () => parseSuppliedDraftRequest({ ...suppliedDraftBody(), notificationTemplate: { rules: [] } }),
    /notificationTemplate\.rules must be a list of at least one rule/,
  );
  assert.throws(
    () => parseSuppliedDraftRequest({
      ...suppliedDraftBody(),
      notificationTemplate: { rules: Array.from({ length: 51 }, (_, index) => ({ ...suppliedRule(), id: `rule-${index}` })) },
    }),
    /at most 50 rules/,
  );

  const parsed = parseSuppliedDraftRequest({
    ...suppliedDraftBody(),
    ownerEmail: ' Owner@Example.com ',
    ownerWalletAddress: '0x1111111111111111111111111111111111111111',
    unknownField: 'dropped',
  });
  assert.equal(parsed.ownerEmail, 'owner@example.com');
  assert.equal(parsed.templateId, 'did:template:supplied-financing-test');
  assert.equal(parsed.notificationTemplate.rules.length, 1);
  assert.deepEqual(parsed.initValues, {});
  assert.equal('unknownField' in parsed, false);

  const withoutRules = parseSuppliedDraftRequest({ ...suppliedDraftBody(), notificationTemplate: undefined });
  assert.equal('notificationTemplate' in withoutRules, false);
});

test('External deploy sends the rules supplied with a draft as webhook rules and leaves the catalog alone', async () => {
  const { ExternalAgreementsService } = requireBackendSource('external/external-agreements.service.ts');
  const { NotificationCatalogService } = requireBackendSource('notifications/notification-catalog.service.ts');
  const agreement = {
    id: 'supplied-draft-1',
    status: 'Draft',
    chainId: 59141,
    displayName: 'Supplied Draft',
    owner: '0x1111111111111111111111111111111111111111',
    json: suppliedDraftBody().agreement,
    variables: {},
    participants: [],
    observers: [],
  };
  const deployBodies = [];
  const lookedUp = [];
  let catalogLookups = 0;
  const catalog = new NotificationCatalogService();
  const service = new ExternalAgreementsService(
    {
      externalApiBaseUrl: 'https://external-api.example.test',
      externalApiKey: 'external-key',
      defaultAgreementChainId: 59141,
      normalizeAgreementChainId: () => 59141,
    },
    {
      findByIdentifier: async () => ({ agreement, ambiguous: false }),
      upsertOne: async (_filter, doc) => Object.assign(agreement, doc),
    },
    { upsertInputMirror: async () => undefined },
    { insertOne: async () => undefined },
    {
      withExternalWebhookChannel: (template) => catalog.withExternalWebhookChannel(template),
      getExternalWebhookTemplateByAgreementTemplateId: async () => {
        catalogLookups += 1;
        return null;
      },
    },
    {
      findByAgreementId: async (agreementId) => {
        lookedUp.push(agreementId);
        return { agreementId, template: suppliedDraftBody().notificationTemplate, createdAt: '2026-11-30T00:00:00.000Z' };
      },
    },
  );
  service.externalApiClient = async () => ({
    validateDeployment: async () => ({ variables: {}, participants: [], observers: [] }),
    deployWithPermit: async (body) => {
      deployBodies.push(body);
      return { id: 'agr_supplied_1', address: '0x2222222222222222222222222222222222222222', chainId: 59141, state: 'PENDING' };
    },
  });

  await service.deployWithPermit('supplied-draft-1', {
    signer: '0x1111111111111111111111111111111111111111',
    deadline: 1,
    signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
  }, {
    wallets: [{ address: '0x1111111111111111111111111111111111111111' }],
  });

  assert.deepEqual(lookedUp, ['supplied-draft-1']);
  assert.equal(catalogLookups, 0);
  assert.equal(deployBodies.length, 1);
  assert.equal(deployBodies[0].notificationTemplate.rules.length, 1);
  assert.equal(deployBodies[0].notificationTemplate.rules[0].id, 'funding-requested');
  assert.equal(deployBodies[0].notificationTemplate.rules[0].notification.channel, 'external_webhook');
  assert.equal(deployBodies[0].notificationTemplate.rules[0].notification.subject, 'Funding requested');
});

test('The supplied-draft command reads its files, refuses unsafe targets and sends nothing on a dry run', async () => {
  const { parseArgs, suppliedDraftsUrl, buildRequestBody, main } = await import(
    pathToFileURL(path.join(appRoot, 'scripts/create-supplied-draft.mjs')).href
  );
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shodai-supplied-draft-'));
  try {
    const agreementFile = path.join(tempDir, 'agreement.json');
    const rulesFile = path.join(tempDir, 'rules.json');
    const body = suppliedDraftBody();
    await fs.writeFile(agreementFile, JSON.stringify(body.agreement));
    await fs.writeFile(rulesFile, JSON.stringify(body.notificationTemplate));
    await fs.writeFile(path.join(tempDir, 'list.json'), '[]');

    assert.throws(() => parseArgs(['--token', 'x']), /Unknown argument: --token/);
    assert.throws(() => parseArgs(['--agreement']), /--agreement needs a value/);
    assert.throws(() => parseArgs(['--agreement', '--dry-run']), /--agreement needs a value/);

    assert.equal(
      suppliedDraftsUrl('https://app.example.test/shodai-reference-api'),
      'https://app.example.test/shodai-reference-api/agreements-api/agreements/admin/supplied-drafts',
    );
    assert.equal(
      suppliedDraftsUrl('http://localhost:4184/'),
      'http://localhost:4184/agreements-api/agreements/admin/supplied-drafts',
    );
    assert.throws(() => suppliedDraftsUrl('http://app.example.test'), /must use https/);
    assert.throws(() => suppliedDraftsUrl('not a url'), /is not a URL/);

    await assert.rejects(buildRequestBody({ agreement: agreementFile }), /Missing --owner-email, --chain-id/);
    await assert.rejects(
      buildRequestBody({ agreement: agreementFile, ownerEmail: 'owner@example.com', chainId: 'linea' }),
      /--chain-id must be a positive whole number/,
    );
    await assert.rejects(
      buildRequestBody({ agreement: path.join(tempDir, 'missing.json'), ownerEmail: 'owner@example.com', chainId: '59141' }),
      /--agreement: cannot read/,
    );
    await assert.rejects(
      buildRequestBody({ agreement: path.join(tempDir, 'list.json'), ownerEmail: 'owner@example.com', chainId: '59141' }),
      /must hold a JSON object/,
    );

    const logged = [];
    const out = { log: (line) => logged.push(line), error: (line) => logged.push(line) };
    const args = [
      '--backend-url', 'https://app.example.test/shodai-reference-api',
      '--agreement', agreementFile,
      '--notifications', rulesFile,
      '--owner-email', 'owner@example.com',
      '--chain-id', '59141',
      '--display-name', 'Financing',
    ];
    // No token in the environment: a dry run must not need one, and sends nothing.
    assert.equal(await main([...args, '--dry-run'], {}, out), 0);
    const dryRun = JSON.parse(logged[0]);
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.wouldSend.templateId, 'did:template:supplied-financing-test');
    assert.equal(dryRun.wouldSend.notificationRuleCount, 1);
    assert.equal(dryRun.wouldSend.chainId, 59141);
    assert.doesNotMatch(logged[0], /Funding requested/);

    await assert.rejects(main(args, {}, out), /SERVICE_AUTH_TOKEN is required/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('A supplied draft is created by the admin route alone, stays out of the catalog and deploys with its own rules', async (t) => {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017';
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 1000 });
  try {
    await mongoClient.connect();
  } catch {
    t.skip('MongoDB is not available on MONGO_URI');
    return;
  }

  const externalCalls = [];
  const externalServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    externalCalls.push({ method: req.method, url: req.url, body });

    if (req.method === 'POST' && req.url === '/v0/agreements/validate-template') {
      if (body?.metadata?.templateId === 'did:template:supplied-invalid') {
        writeJson(res, 400, errorEnvelope('bad_request', 'execution.states is empty', 'req_supplied_invalid'));
        return;
      }
      writeJson(res, 201, successEnvelope({
        templateId: body?.metadata?.templateId || null,
        participantVariableKeys: [],
        inputIds: Object.keys(body?.execution?.inputs || {}),
        stateIds: Object.keys(body?.execution?.states || {}),
        warnings: [],
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v0/agreements/validate') {
      writeJson(res, 201, successEnvelope({
        templateId: body?.agreement?.metadata?.templateId || null,
        participantVariableKeys: [],
        participants: body?.participants || [],
        observers: body?.observers || [],
        variables: body?.initValues || {},
        contributors: [],
        warnings: [],
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v0/agreements/deploy-with-permit') {
      writeJson(res, 201, successEnvelope({
        id: 'external-supplied-1',
        address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        chainId: body?.chainId,
        status: 'Deployed',
        state: 'AWAITING_FUNDING',
        variables: body?.initValues || {},
        participants: body?.participants || [],
        observers: body?.observers || [],
        onChain: { owner: body?.signer },
        displayName: body?.displayName,
      }));
      return;
    }
    writeJson(res, 404, { statusCode: 404, message: `No fake external route for ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => externalServer.listen(0, '127.0.0.1', resolve));
  const externalPort = externalServer.address().port;

  // The notification catalog for this run: the vendored rules for the MOU, and
  // rules for a template id that the agreement catalog does not hold.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shodai-supplied-draft-run-'));
  const notificationTemplatesDir = path.join(tempDir, 'notification-templates');
  await fs.mkdir(notificationTemplatesDir);
  await fs.copyFile(
    path.join(appRoot, 'data/notification-templates/mou.notifications.json'),
    path.join(notificationTemplatesDir, 'mou.notifications.json'),
  );
  await fs.writeFile(path.join(notificationTemplatesDir, 'rules-only.notifications.json'), JSON.stringify({
    metadata: { id: 'ntpl:rules-only-test', agreementTemplateId: 'did:template:rules-only-test', version: '1.0.0' },
    rules: [suppliedRule()],
  }));

  const port = 5390 + Math.floor(Math.random() * 200);
  const dbName = `standalone_agreements_supplied_draft_${process.pid}_${port}`;
  const child = spawnBackend({
    ...process.env,
    NODE_ENV: 'test',
    AGREEMENTS_BACKEND_PORT: String(port),
    MONGO_URI: mongoUri,
    MONGO_DB_NAME: dbName,
    SERVICE_AUTH_TOKEN: serviceToken,
    EXTERNAL_API_BASE_URL: `http://127.0.0.1:${externalPort}`,
    EXTERNAL_API_KEY: 'supplied-external-key',
    SHODAI_WEBHOOK_SECRET: 'whsec_supplied',
    NOTIFICATION_TEMPLATES_DIR: notificationTemplatesDir,
  });
  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  const base = `http://localhost:${port}`;
  const adminUrl = `${base}/agreements-api/agreements/admin/supplied-drafts`;
  const postSupplied = (body, headers = { 'x-service-token': serviceToken }) => fetch(adminUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const signIn = async (token) => {
    const response = await fetch(`${base}/auth-api/auth/signin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, freshAuth: true }),
    });
    const body = await readJsonResponse(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };

  try {
    await waitForHealth(port, child, () => logs);
    const db = mongoClient.db(dbName);

    const ownerWallet = '0x1111111111111111111111111111111111111111';
    const ownerToken = tokenFor({ userId: 'supplied-owner', email: 'supplied-owner@example.com', wallet: ownerWallet });
    const strangerToken = tokenFor({
      userId: 'supplied-stranger',
      email: 'supplied-stranger@example.com',
      wallet: '0x3333333333333333333333333333333333333333',
    });
    const twoWalletToken = `agreements-dev:${Buffer.from(JSON.stringify({
      userId: 'supplied-two-wallets',
      email: 'supplied-two-wallets@example.com',
      wallets: [
        { address: '0x4444444444444444444444444444444444444444', chain: 'EVM', wallet_name: 'Agreements', wallet_provider: 'test' },
        { address: '0x5555555555555555555555555555555555555555', chain: 'EVM', wallet_name: 'Agreements', wallet_provider: 'test' },
      ],
    })).toString('base64url')}`;
    await signIn(ownerToken);
    await signIn(strangerToken);
    await signIn(twoWalletToken);
    const ownerAuth = { authorization: `Bearer ${ownerToken}` };
    const strangerAuth = { authorization: `Bearer ${strangerToken}` };

    const body = { ...suppliedDraftBody(), ownerEmail: 'supplied-owner@example.com', displayName: 'Financing round' };

    // Refusals. None of them may leave a draft or stored rules behind.
    const noToken = await postSupplied(body, {});
    assert.equal(noToken.status, 401, await noToken.text());
    const wrongToken = await postSupplied(body, { 'x-service-token': 'wrong-service-token' });
    assert.equal(wrongToken.status, 401, await wrongToken.text());
    const userToken = await postSupplied(body, ownerAuth);
    assert.equal(userToken.status, 401, await userToken.text());

    // A template id of the agreement catalog. This one has no notification rules in this run.
    const catalogId = await postSupplied({
      ...body,
      agreement: { ...body.agreement, metadata: { templateId: 'did:template:service-retainer-manual-balance-v0-1' } },
    });
    const catalogIdBody = await readJsonResponse(catalogId);
    assert.equal(catalogId.status, 409, JSON.stringify(catalogIdBody));
    assert.match(catalogIdBody.message, /belongs to a catalog template/);

    const catalogMetadataId = await postSupplied({
      ...body,
      agreement: { ...body.agreement, metadata: { id: 'did:template:service-retainer-onchain-balance-v0-1' } },
    });
    assert.equal(catalogMetadataId.status, 409, await catalogMetadataId.text());

    // A template id that only the notification catalog knows.
    const rulesCatalogId = await postSupplied({
      ...body,
      agreement: { ...body.agreement, metadata: { templateId: 'did:template:rules-only-test' } },
    });
    const rulesCatalogIdBody = await readJsonResponse(rulesCatalogId);
    assert.equal(rulesCatalogId.status, 409, JSON.stringify(rulesCatalogIdBody));
    assert.match(rulesCatalogIdBody.message, /belongs to a catalog template/);

    const unknownOwner = await postSupplied({ ...body, ownerEmail: 'nobody@example.com' });
    const unknownOwnerBody = await readJsonResponse(unknownOwner);
    assert.equal(unknownOwner.status, 404, JSON.stringify(unknownOwnerBody));
    assert.match(unknownOwnerBody.message, /No user has signed in as nobody@example\.com/);
    assert.equal(await db.collection('user_contacts').countDocuments({ valueNormalized: 'nobody@example.com' }), 0);

    const twoWallets = await postSupplied({ ...body, ownerEmail: 'supplied-two-wallets@example.com' });
    const twoWalletsBody = await readJsonResponse(twoWallets);
    assert.equal(twoWallets.status, 400, JSON.stringify(twoWalletsBody));
    assert.match(twoWalletsBody.message, /has 2 wallets/);

    const foreignWallet = await postSupplied({ ...body, ownerWalletAddress: '0x4444444444444444444444444444444444444444' });
    const foreignWalletBody = await readJsonResponse(foreignWallet);
    assert.equal(foreignWallet.status, 400, JSON.stringify(foreignWalletBody));
    assert.match(foreignWalletBody.message, /is not a wallet of supplied-owner@example\.com/);

    const unsupportedChain = await postSupplied({ ...body, chainId: 424242 });
    const unsupportedChainBody = await readJsonResponse(unsupportedChain);
    assert.equal(unsupportedChain.status, 400, JSON.stringify(unsupportedChainBody));
    assert.match(unsupportedChainBody.message, /Unsupported chainId/);

    const badRules = await postSupplied({ ...body, notificationTemplate: { rules: [{ id: 'only-an-id' }] } });
    const badRulesBody = await readJsonResponse(badRules);
    assert.equal(badRules.status, 400, JSON.stringify(badRulesBody));
    assert.match(badRulesBody.message, /rules\[0\]\.trigger must be an object with a type/);

    const invalidAgreement = await postSupplied({
      ...body,
      agreement: { ...body.agreement, metadata: { templateId: 'did:template:supplied-invalid' } },
    });
    const invalidAgreementBody = await readJsonResponse(invalidAgreement);
    assert.equal(invalidAgreement.status, 400, JSON.stringify(invalidAgreementBody));
    assert.match(invalidAgreementBody.message, /execution\.states is empty/);

    assert.equal(await db.collection('agreements').countDocuments({}), 0);
    assert.equal(await db.collection('supplied_notification_templates').countDocuments({}), 0);

    // Created.
    const created = await postSupplied(body);
    const createdBody = await readJsonResponse(created);
    assert.equal(created.status, 201, JSON.stringify(createdBody));
    assert.equal(createdBody.status, 'Draft');
    assert.equal(createdBody.owner, ownerWallet);
    assert.equal(createdBody.chainId, 59141);
    assert.equal(createdBody.displayName, 'Financing round');
    assert.equal(createdBody.templateId, 'did:template:supplied-financing-test');
    assert.equal(createdBody.notificationRuleCount, 1);
    assert.equal(createdBody.url, `http://localhost:5184/agreements/document/${createdBody.id}`);
    assert.deepEqual(Object.keys(createdBody).sort(), [
      'chainId', 'displayName', 'id', 'notificationRuleCount', 'owner', 'status', 'templateId', 'url',
    ]);

    const storedRules = await db.collection('supplied_notification_templates').findOne({ agreementId: createdBody.id });
    assert.equal(storedRules.template.rules[0].notification.channel, 'email');

    // The owner has an ordinary draft.
    const ownerGet = await fetch(`${base}/agreements-api/agreements/${createdBody.id}`, { headers: ownerAuth });
    const ownerGetText = await ownerGet.text();
    assert.equal(ownerGet.status, 200, ownerGetText);
    const ownerDraft = JSON.parse(ownerGetText);
    assert.equal(ownerDraft.status, 'Draft');
    assert.equal(ownerDraft.templateSource, 'supplied');
    assert.equal(ownerDraft.json.metadata.templateId, 'did:template:supplied-financing-test');
    assert.equal(ownerDraft.json.content.data, body.agreement.content.data);
    // The agreement record does not carry the rules. They have a route of their own,
    // for those who may read the agreement, which the Notifications tab uses.
    assert.doesNotMatch(ownerGetText, /Funding requested|notificationTemplate|funding-requested/);
    const rulesUrl = `${base}/agreements-api/agreements/${createdBody.id}/notification-template`;
    const ownerRules = await fetch(rulesUrl, { headers: ownerAuth });
    const ownerRulesBody = await readJsonResponse(ownerRules);
    assert.equal(ownerRules.status, 200, JSON.stringify(ownerRulesBody));
    assert.deepEqual(ownerRulesBody.rules.map((rule) => [rule.id, rule.notification.subject]), [['funding-requested', 'Funding requested']]);
    const strangerRules = await fetch(rulesUrl, { headers: strangerAuth });
    assert.equal(strangerRules.status, 403, await strangerRules.text());
    const anonymousRules = await fetch(rulesUrl);
    assert.equal(anonymousRules.status, 401, await anonymousRules.text());

    const ownerList = await readJsonResponse(await fetch(`${base}/agreements-api/agreements`, { headers: ownerAuth }));
    assert.deepEqual(ownerList.map((entry) => entry.id), [createdBody.id]);

    // Nobody else sees it, and it is in no catalog.
    const strangerList = await readJsonResponse(await fetch(`${base}/agreements-api/agreements`, { headers: strangerAuth }));
    assert.deepEqual(strangerList, []);
    const strangerGet = await fetch(`${base}/agreements-api/agreements/${createdBody.id}`, { headers: strangerAuth });
    assert.equal(strangerGet.status, 403, await strangerGet.text());

    const templates = await fetch(`${base}/agreements-api/templates`);
    const templatesText = await templates.text();
    assert.equal(templates.status, 200, templatesText);
    assert.deepEqual(JSON.parse(templatesText).map((template) => template.templateId).sort(), vendoredTemplateIds);
    assert.doesNotMatch(templatesText, /supplied-financing-test/);
    const templateById = await fetch(`${base}/agreements-api/templates/${encodeURIComponent('did:template:supplied-financing-test')}`);
    assert.equal(templateById.status, 404, await templateById.text());
    const available = await readJsonResponse(await fetch(`${base}/agreements-api/agreements/templates/available`, { headers: ownerAuth }));
    assert.deepEqual(available, { defaultTemplateIds: vendoredTemplateIds, whitelistedTemplateIds: [] });
    const rulesByTemplate = await fetch(
      `${base}/agreements-api/notifications/templates/by-agreement-template/${encodeURIComponent('did:template:supplied-financing-test')}`,
      { headers: ownerAuth },
    );
    assert.equal(rulesByTemplate.status, 404, await rulesByTemplate.text());
    const catalogCreate = await fetch(`${base}/agreements-api/agreements`, {
      method: 'POST',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'did:template:supplied-financing-test', chainId: 59141 }),
    });
    assert.equal(catalogCreate.status, 400, await catalogCreate.text());

    // It is filled in and deployed like any draft, with the supplied rules as webhook rules.
    const participants = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/participants`, {
      method: 'PUT',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({
        participants: [{ variableKey: 'investor', email: 'investor@example.com', walletAddress: '0x2222222222222222222222222222222222222222' }],
      }),
    });
    assert.equal(participants.status, 200, await participants.text());
    const observers = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/observers`, {
      method: 'PUT',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ observers: ['supplied-observer@example.com'] }),
    });
    assert.equal(observers.status, 200, await observers.text());
    const amount = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/values`, {
      method: 'PATCH',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ values: { amount: '250000' } }),
    });
    assert.equal(amount.status, 200, await amount.text());

    // A participant and an observer may read the draft. Only its owner may deploy it:
    // each of them, signing with a wallet of their own and sending a changed amount,
    // is refused before anything reaches the API, and the draft stays as it was.
    const investorWallet = '0x2222222222222222222222222222222222222222';
    const investorToken = tokenFor({ userId: 'supplied-investor', email: 'investor@example.com', wallet: investorWallet });
    const observerWallet = '0x6666666666666666666666666666666666666666';
    const observerToken = tokenFor({ userId: 'supplied-observer', email: 'supplied-observer@example.com', wallet: observerWallet });
    await signIn(investorToken);
    await signIn(observerToken);
    const draftBeforeRefusals = await db.collection('agreements').findOne({ id: createdBody.id }, { projection: { _id: 0 } });
    assert.equal(draftBeforeRefusals.variables.amount, '250000');
    for (const [who, token, wallet] of [['participant', investorToken, investorWallet], ['observer', observerToken, observerWallet]]) {
      const auth = { authorization: `Bearer ${token}` };
      const readable = await fetch(`${base}/agreements-api/agreements/${createdBody.id}`, { headers: auth });
      assert.equal(readable.status, 200, `${who}: ${await readable.text()}`);
      const callsBefore = externalCalls.length;
      const refused = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/deploy-with-permit`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          signer: wallet,
          deadline: Math.floor(Date.now() / 1000) + 3600,
          signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
          initValues: { amount: '1' },
        }),
      });
      const refusedBody = await readJsonResponse(refused);
      assert.equal(refused.status, 403, `${who}: ${JSON.stringify(refusedBody)}`);
      assert.match(refusedBody.message, /Only the owner can deploy this draft/, who);
      assert.equal(externalCalls.length, callsBefore, `${who}: the refusal must not call the API`);
      assert.deepEqual(
        await db.collection('agreements').findOne({ id: createdBody.id }, { projection: { _id: 0 } }),
        draftBeforeRefusals,
        `${who}: the refusal must leave the draft unchanged`,
      );
    }

    const strangerDeploy = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { ...strangerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ signer: '0x3333333333333333333333333333333333333333', deadline: 1, signature: `0x${'1'.repeat(130)}` }),
    });
    assert.equal(strangerDeploy.status, 403, await strangerDeploy.text());

    const deploy = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({
        signer: ownerWallet,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
      }),
    });
    const deployBody = await readJsonResponse(deploy);
    assert.equal(deploy.status, 201, JSON.stringify(deployBody));
    assert.equal(deployBody.status, 'Deployed');
    assert.equal(deployBody.externalAgreementId, 'external-supplied-1');
    assert.equal(deployBody.templateSource, 'supplied');
    assert.doesNotMatch(JSON.stringify(deployBody), /Funding requested|notificationTemplate/);

    const deployCalls = externalCalls.filter((call) => call.url === '/v0/agreements/deploy-with-permit');
    assert.equal(deployCalls.length, 1);
    assert.equal(deployCalls[0].body.agreement.metadata.templateId, 'did:template:supplied-financing-test');
    assert.deepEqual(deployCalls[0].body.notificationTemplate.rules.map((rule) => [rule.id, rule.notification.channel, rule.notification.subject]), [
      ['funding-requested', 'external_webhook', 'Funding requested'],
    ]);
    assert.equal(deployCalls[0].body.participants[0].email, 'investor@example.com');
    assert.equal(deployCalls[0].body.signer, ownerWallet);
    assert.equal(deployCalls[0].body.initValues.amount, '250000');

    // Once it is deployed, a participant who tries to deploy it again is refused the same way.
    const investorRedeploy = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { authorization: `Bearer ${investorToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ signer: investorWallet, deadline: Math.floor(Date.now() / 1000) + 3600, signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b` }),
    });
    assert.equal(investorRedeploy.status, 403, await investorRedeploy.text());
    const ownerRedeploy = await fetch(`${base}/agreements-api/agreements/${createdBody.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ signer: ownerWallet, deadline: Math.floor(Date.now() / 1000) + 3600, signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b` }),
    });
    assert.equal(ownerRedeploy.status, 409, await ownerRedeploy.text());
    assert.equal(externalCalls.filter((call) => call.url === '/v0/agreements/deploy-with-permit').length, 1);

    // The participant named by email reads it in the app; a stranger still cannot.
    const investorGet = await fetch(`${base}/agreements-api/agreements/${createdBody.id}`, { headers: { authorization: `Bearer ${investorToken}` } });
    assert.equal(investorGet.status, 200, await investorGet.text());
    const investorRules = await fetch(rulesUrl, { headers: { authorization: `Bearer ${investorToken}` } });
    const investorRulesBody = await readJsonResponse(investorRules);
    assert.equal(investorRules.status, 200, JSON.stringify(investorRulesBody));
    assert.equal(investorRulesBody.rules[0].id, 'funding-requested');
    const strangerGetDeployed = await fetch(`${base}/agreements-api/agreements/${createdBody.id}`, { headers: strangerAuth });
    assert.equal(strangerGetDeployed.status, 403, await strangerGetDeployed.text());

    // A catalog draft still deploys with the catalog's rules.
    const catalogDraft = await readJsonResponse(await fetch(`${base}/agreements-api/agreements`, {
      method: 'POST',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'did:template:mou-v1', chainId: 59141 }),
    }));
    assert.equal(catalogDraft.status, 'Draft', JSON.stringify(catalogDraft));
    assert.equal('templateSource' in catalogDraft, false);
    // A catalog draft's rules come from the catalog, through the same route.
    const catalogRules = await readJsonResponse(await fetch(
      `${base}/agreements-api/agreements/${catalogDraft.id}/notification-template`,
      { headers: ownerAuth },
    ));
    assert.equal(catalogRules.metadata.agreementTemplateId, 'did:template:mou-v1');
    assert.ok(!catalogRules.rules.some((rule) => rule.id === 'funding-requested'));
    const catalogDeploy = await fetch(`${base}/agreements-api/agreements/${catalogDraft.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { ...ownerAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ signer: ownerWallet, deadline: Math.floor(Date.now() / 1000) + 3600, signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b` }),
    });
    assert.equal(catalogDeploy.status, 201, await catalogDeploy.text());
    const catalogDeployCall = externalCalls.filter((call) => call.url === '/v0/agreements/deploy-with-permit')[1];
    assert.equal(catalogDeployCall.body.notificationTemplate.metadata.agreementTemplateId, 'did:template:mou-v1');
    assert.ok(catalogDeployCall.body.notificationTemplate.rules.every((rule) => rule.notification.channel === 'external_webhook'));
    assert.ok(!catalogDeployCall.body.notificationTemplate.rules.some((rule) => rule.id === 'funding-requested'));

    // Ownership belongs to the account, not to the wallet in use: an owner with two
    // linked wallets creates a draft with the first and deploys it signing with the second.
    const twoWalletAuth = { authorization: `Bearer ${twoWalletToken}` };
    const twoWalletDraft = await readJsonResponse(await fetch(`${base}/agreements-api/agreements`, {
      method: 'POST',
      headers: { ...twoWalletAuth, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'did:template:mou-v1', chainId: 59141 }),
    }));
    assert.equal(twoWalletDraft.owner, '0x4444444444444444444444444444444444444444', JSON.stringify(twoWalletDraft));
    const secondWalletDeploy = await fetch(`${base}/agreements-api/agreements/${twoWalletDraft.id}/deploy-with-permit`, {
      method: 'POST',
      headers: { ...twoWalletAuth, 'content-type': 'application/json' },
      body: JSON.stringify({
        signer: '0x5555555555555555555555555555555555555555',
        deadline: Math.floor(Date.now() / 1000) + 3600,
        signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
      }),
    });
    assert.equal(secondWalletDeploy.status, 201, await secondWalletDeploy.text());
    const secondWalletDeployCall = externalCalls.filter((call) => call.url === '/v0/agreements/deploy-with-permit')[2];
    assert.equal(secondWalletDeployCall.body.signer, '0x5555555555555555555555555555555555555555');

    // The command creates one too, and deleting a supplied draft removes its rules.
    const agreementFile = path.join(tempDir, 'agreement.json');
    const rulesFile = path.join(tempDir, 'rules.json');
    await fs.writeFile(agreementFile, JSON.stringify(body.agreement));
    await fs.writeFile(rulesFile, JSON.stringify(body.notificationTemplate));
    const { main } = await import(pathToFileURL(path.join(appRoot, 'scripts/create-supplied-draft.mjs')).href);
    const logged = [];
    const errors = [];
    const out = { log: (line) => logged.push(line), error: (line) => errors.push(line) };
    const commandArgs = [
      '--backend-url', base,
      '--agreement', agreementFile,
      '--notifications', rulesFile,
      '--owner-email', 'supplied-owner@example.com',
      '--chain-id', '59141',
      '--display-name', 'From the command',
    ];
    assert.equal(await main(commandArgs, { SERVICE_AUTH_TOKEN: 'wrong-service-token' }, out), 1);
    assert.match(errors[0], /The backend refused the draft \(401\): Invalid service token/);
    assert.equal(await main(commandArgs, { SERVICE_AUTH_TOKEN: serviceToken }, out), 0, errors.join('\n'));
    const fromCommand = JSON.parse(logged[0]);
    assert.equal(fromCommand.displayName, 'From the command');
    assert.equal(fromCommand.notificationRuleCount, 1);
    assert.equal(await db.collection('supplied_notification_templates').countDocuments({ agreementId: fromCommand.id }), 1);

    const strangerDelete = await fetch(`${base}/agreements-api/agreements/${fromCommand.id}`, { method: 'DELETE', headers: strangerAuth });
    assert.equal(strangerDelete.status, 403, await strangerDelete.text());
    assert.equal(await db.collection('supplied_notification_templates').countDocuments({ agreementId: fromCommand.id }), 1);
    const ownerDelete = await fetch(`${base}/agreements-api/agreements/${fromCommand.id}`, { method: 'DELETE', headers: ownerAuth });
    assert.equal(ownerDelete.status, 200, await ownerDelete.text());
    assert.equal(await db.collection('agreements').countDocuments({ id: fromCommand.id }), 0);
    const deletedRules = await fetch(`${base}/agreements-api/agreements/${fromCommand.id}/notification-template`, { headers: ownerAuth });
    assert.equal(deletedRules.status, 404, await deletedRules.text());
    assert.equal(await db.collection('supplied_notification_templates').countDocuments({ agreementId: fromCommand.id }), 0);
    assert.equal(await db.collection('supplied_notification_templates').countDocuments({ agreementId: createdBody.id }), 1);
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => undefined);
    await mongoClient.db(dbName).dropDatabase();
    await mongoClient.close();
    await new Promise((resolve) => externalServer.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

function suppliedRule() {
  return {
    id: 'funding-requested',
    name: 'Funding requested',
    trigger: { type: 'onTransition', inputs: ['__deploy'] },
    recipients: ['*'],
    notification: { channel: 'email', subject: 'Funding requested', body: 'Please review the financing agreement.' },
  };
}

function suppliedDraftBody() {
  return {
    ownerEmail: 'owner@example.com',
    chainId: 59141,
    agreement: {
      metadata: { templateId: 'did:template:supplied-financing-test', name: 'Supplied financing (test)' },
      content: { type: 'md', data: '# Financing\n\nThe investor funds {{amount}}.' },
      variables: {
        investor: { type: 'address', subType: 'participant', name: 'Investor' },
        amount: { type: 'string', name: 'Amount' },
      },
      execution: {
        initialize: { initialState: 'AWAITING_FUNDING' },
        states: { AWAITING_FUNDING: {}, FUNDED: {} },
        inputs: {},
        transitions: [],
      },
    },
    notificationTemplate: {
      metadata: { id: 'ntpl:supplied-financing-test', version: '1.0.0' },
      rules: [suppliedRule()],
    },
  };
}

async function waitForWebhookEvent(db, eventId, predicate, { projection = { _id: 0 }, timeoutMs = 3000 } = {}) {
  const started = Date.now();
  let lastEvent = null;
  while (Date.now() - started < timeoutMs) {
    lastEvent = await db.collection('webhook_events').findOne(
      { eventId },
      { projection },
    );
    if (lastEvent && predicate(lastEvent)) return lastEvent;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Timed out waiting for webhook event ${eventId}; last event: ${JSON.stringify(lastEvent)}`);
}

async function insertWebhookAgreement(db, overrides) {
  const now = new Date().toISOString();
  await db.collection('agreements').insertOne({
    id: overrides.id,
    externalAgreementId: overrides.externalAgreementId,
    address: overrides.address,
    status: 'Deployed',
    chainId: overrides.chainId || 59141,
    displayName: overrides.displayName,
    owner: '0x1111111111111111111111111111111111111111',
    contributors: ['0x1111111111111111111111111111111111111111'],
    json: { metadata: { templateId: 'did:template:webhook-v1' }, execution: { initialState: 'PENDING_ACCEPTANCE' } },
    variables: overrides.variables || {},
    participants: [],
    observers: [],
    state: 'PENDING_ACCEPTANCE',
    createdAt: now,
    updatedAt: now,
  });
}

function transitionEvent({ id, agreementId, agreementName, createdAt, fromState, toState, inputId }) {
  return {
    id,
    type: 'agreement.transitioned',
    apiVersion: '2026-06-01',
    createdAt,
    data: {
      agreementId,
      agreementName,
      templateId: 'did:template:webhook-v1',
      fromState,
      toState,
      inputId,
    },
  };
}

async function sendWebhookEvent(port, event, secret) {
  const rawBody = JSON.stringify(event);
  return fetch(`http://localhost:${port}/shodai/webhooks`, {
    method: 'POST',
    headers: webhookHeaders(rawBody, event.id, secret),
    body: rawBody,
  });
}

function requireBackendSource(sourcePath) {
  if (!backendSourceRegistered) {
    require('reflect-metadata');
    require('ts-node/register');
    require('tsconfig-paths/register');
    backendSourceRegistered = true;
  }

  return require(path.join(appRoot, 'backend/src', sourcePath));
}

function createMockExternalAgreementsService(db) {
  const { ExternalAgreementsService } = requireBackendSource('external/external-agreements.service.ts');
  const { AgreementRepository } = requireBackendSource('database/repositories/agreement.repository.ts');
  const { AgreementInputRepository } = requireBackendSource('database/repositories/agreement-input.repository.ts');
  const { ExternalApiEventRepository } = requireBackendSource('database/repositories/external-api-event.repository.ts');
  const { SuppliedNotificationTemplateRepository } = requireBackendSource('database/repositories/supplied-notification-template.repository.ts');
  const mongo = { collection: async (name) => db.collection(name) };
  return new ExternalAgreementsService(
    {
      externalApiBaseUrl: 'mock',
      defaultAgreementChainId: 59141,
    },
    new AgreementRepository(mongo),
    new AgreementInputRepository(mongo),
    new ExternalApiEventRepository(mongo),
    undefined,
    new SuppliedNotificationTemplateRepository(mongo),
  );
}

async function writeExport(dir, collections) {
  const names = {
    users: 'users.json',
    user_identities: 'user_identities.json',
    user_contacts: 'user_contacts.json',
    user_wallets: 'user_wallets.json',
    agreements: 'agreements.json',
    agreement_inputs: 'inputs.json',
    template_access: 'template_access.json',
  };
  for (const [key, value] of Object.entries(collections)) {
    await fs.writeFile(path.join(dir, names[key]), JSON.stringify(value, null, 2));
  }
}

function migrationFixtureExport() {
  return {
    users: [{ _id: { $oid: '64f000000000000000000001' }, id: 'user-1', email: 'owner@example.com' }],
    user_identities: [{ _id: { $oid: '64f000000000000000000002' }, id: 'identity-1', userId: 'user-1', provider: 'dynamic', subject: 'dyn-user-1' }],
    user_contacts: [{ _id: { $oid: '64f000000000000000000003' }, id: 'contact-1', userId: 'user-1', type: 'email', valueNormalized: 'owner@example.com' }],
    user_wallets: [{ _id: { $oid: '64f000000000000000000004' }, id: 'wallet-1', userId: 'user-1', address: '0x1111111111111111111111111111111111111111' }],
    agreements: [{ _id: { $oid: '64f000000000000000000005' }, id: 'agreement-1', owner: '0x1111111111111111111111111111111111111111' }],
    agreement_inputs: [{ _id: { $oid: '64f000000000000000000006' }, id: 'input-1', agreementId: 'agreement-1', inputId: 'sign' }],
    template_access: [
      { _id: { $oid: '64f000000000000000000007' }, kind: 'global-default', templateIds: ['did:template:mou-v1'] },
      { _id: { $oid: '64f000000000000000000008' }, id: 'access-1', kind: 'user-whitelist', platformUserId: 'user-1', templateIds: ['did:template:msa-v1'] },
    ],
  };
}

async function runMigration(inputDir, { dbName = 'standalone_agreements_migration_test', dryRun = true } = {}) {
  const args = ['scripts/migrate-from-legacy-export.mjs', inputDir];
  if (dryRun) args.push('--dry-run');
  const child = spawn('node', args, {
    cwd: appRoot,
    env: {
      ...process.env,
      MONGO_URI: 'mongodb://localhost:27017',
      MONGO_DB_NAME: dbName,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const [code] = await once(child, 'exit');
  return { code, stdout, stderr, output: `${stdout}${stderr}` };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function successEnvelope(data, requestId = 'req_test') {
  return {
    data,
    meta: { apiVersion: 'v0', requestId },
  };
}

function listEnvelope(data, requestId = 'req_test', pageInfo = {}) {
  return {
    data,
    pageInfo: { limit: 25, nextCursor: null, ...pageInfo },
    meta: { apiVersion: 'v0', requestId },
  };
}

function errorEnvelope(code, message, requestId = 'req_test_error', details) {
  return {
    error: {
      code,
      message,
      details,
      requestId,
    },
  };
}

function writeJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function webhookHeaders(rawBody, eventId, secret, timestamp = String(Math.floor(Date.now() / 1000))) {
  const signature = createHmac('sha256', secret)
    .update(timestamp)
    .update('.')
    .update(rawBody)
    .digest('hex');
  return {
    'content-type': 'application/json',
    'x-shodai-webhook-id': eventId,
    'x-shodai-webhook-timestamp': timestamp,
    'x-shodai-webhook-signature': `sha256=${signature}`,
  };
}

async function waitForHealth(port, child, getLogs) {
  const started = Date.now();
  while (Date.now() - started < 10000) {
    if (child.exitCode !== null) {
      throw new Error(`Nest backend exited early with ${child.exitCode}\n${getLogs()}`);
    }
    try {
      const response = await fetch(`http://localhost:${port}/health`);
      if (response.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  throw new Error(`Timed out waiting for Nest backend\n${getLogs()}`);
}

async function readJsonResponse(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function tokenFor({ userId, email, wallet }) {
  return `agreements-dev:${Buffer.from(JSON.stringify({
    userId,
    email,
    wallets: [{ address: wallet, chain: 'EVM', wallet_name: 'Agreements', wallet_provider: 'test' }],
  })).toString('base64url')}`;
}
