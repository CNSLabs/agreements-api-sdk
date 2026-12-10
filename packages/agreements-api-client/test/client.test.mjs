import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodeAbiParameters, keccak256 } from 'viem';
import { ApiClient } from '../dist/index.js';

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

describe('ApiClient agreement requests', () => {
  it('preserves chainId in deployment validation and deploy-with-permit bodies', async () => {
    const calls = [];
    const client = new ApiClient({
      baseUrl: 'https://external-api.example.test',
      apiKey: 'external-key',
      fetch: async (url, init = {}) => {
        calls.push({
          url: String(url),
          method: init.method,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });

        if (String(url).endsWith('/validate')) {
          return jsonResponse(201, successEnvelope({
            templateId: 'template-1',
            participantVariableKeys: [],
            participants: [],
            observers: [],
            variables: {},
            contributors: [],
            warnings: [],
          }));
        }

        return jsonResponse(201, successEnvelope({
          id: 'agreement-1',
          address: '0x1111111111111111111111111111111111111111',
          chainId: 59141,
          status: 'Deployed',
          state: 'Active',
          displayName: 'SDK contract test',
          createdAt: '2026-06-03T00:00:00.000Z',
          updatedAt: '2026-06-03T00:00:00.000Z',
        }));
      },
    });

    await client.validateDeployment({
      agreement: { metadata: { id: 'template-1' } },
      chainId: 59141,
      initValues: {},
      participants: [],
      observers: [],
    });
    await client.deployWithPermit({
      agreement: { metadata: { id: 'template-1' } },
      displayName: 'SDK contract test',
      chainId: 59141,
      signer: '0x1111111111111111111111111111111111111111',
      deadline: 1,
      signature: `0x${'1'.repeat(64)}${'2'.repeat(64)}1b`,
    });

    assert.deepEqual(calls.map((call) => [call.method, call.url]), [
      ['POST', 'https://external-api.example.test/v0/agreements/validate'],
      ['POST', 'https://external-api.example.test/v0/agreements/deploy-with-permit'],
    ]);
    assert.equal(calls[0].body.chainId, 59141);
    assert.equal(calls[1].body.chainId, 59141);
  });
});

describe('ApiClient webhook requests', () => {
  it('manages webhook subscriptions through typed helpers', async () => {
    const calls = [];
    const activeWebhook = {
      id: 'wh_123',
      principalId: 'principal-1',
      createdByApiKeyId: 'key-1',
      url: 'https://example.com/shodai/webhooks',
      status: 'active',
      eventTypes: ['agreement.transitioned', 'agreement.notification.triggered'],
      filters: {
        templateIds: ['did:template:service-retainer-v0-1'],
        ruleIds: ['deployment-follow-up'],
      },
      createdAt: '2026-06-03T00:00:00.000Z',
      updatedAt: '2026-06-03T00:00:00.000Z',
    };
    const disabledWebhook = {
      ...activeWebhook,
      status: 'disabled',
      updatedAt: '2026-06-03T00:05:00.000Z',
    };
    const client = new ApiClient({
      baseUrl: 'https://external-api.example.test',
      apiKey: 'external-key',
      fetch: async (url, init = {}) => {
        const path = new URL(String(url)).pathname;
        const method = init.method;
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url: String(url), method, body });

        if (method === 'POST' && path === '/v0/webhooks') {
          return jsonResponse(201, successEnvelope({
            ...activeWebhook,
            secret: 'whsec_test_secret',
          }));
        }
        if (method === 'GET' && path === '/v0/webhooks') {
          return jsonResponse(200, {
            data: [activeWebhook],
            pageInfo: {
              hasNextPage: false,
              hasPreviousPage: false,
            },
          });
        }
        if (method === 'GET' && path === '/v0/webhooks/wh_123') {
          return jsonResponse(200, successEnvelope(activeWebhook));
        }
        if (method === 'PATCH' && path === '/v0/webhooks/wh_123') {
          return jsonResponse(200, successEnvelope({
            ...activeWebhook,
            filters: body.filters,
          }));
        }
        if (method === 'DELETE' && path === '/v0/webhooks/wh_123') {
          return jsonResponse(200, successEnvelope(disabledWebhook));
        }
        if (method === 'POST' && path === '/v0/webhooks/wh_123/test') {
          return jsonResponse(201, successEnvelope({
            ok: true,
            deliveryId: 'wd_123',
            status: 'succeeded',
            responseStatus: 204,
          }));
        }

        return jsonResponse(404, { error: { message: `Unexpected ${method} ${path}` } });
      },
    });

    const created = await client.createWebhook({
      url: 'https://example.com/shodai/webhooks',
      eventTypes: ['agreement.transitioned', 'agreement.notification.triggered'],
      filters: {
        templateIds: ['did:template:service-retainer-v0-1'],
        ruleIds: ['deployment-follow-up'],
      },
    });
    const listed = await client.listWebhooks();
    const fetched = await client.getWebhook('wh_123');
    const updated = await client.updateWebhook('wh_123', {
      filters: { ruleIds: ['payment-reminder'] },
    });
    const deleted = await client.deleteWebhook('wh_123');
    const testResult = await client.testWebhook('wh_123');

    assert.equal(created.secret, 'whsec_test_secret');
    assert.equal(listed.data[0].id, 'wh_123');
    assert.equal(fetched.id, 'wh_123');
    assert.deepEqual(updated.filters, { ruleIds: ['payment-reminder'] });
    assert.equal(deleted.status, 'disabled');
    assert.equal(testResult.ok, true);

    assert.deepEqual(calls.map((call) => [call.method, call.url]), [
      ['POST', 'https://external-api.example.test/v0/webhooks'],
      ['GET', 'https://external-api.example.test/v0/webhooks'],
      ['GET', 'https://external-api.example.test/v0/webhooks/wh_123'],
      ['PATCH', 'https://external-api.example.test/v0/webhooks/wh_123'],
      ['DELETE', 'https://external-api.example.test/v0/webhooks/wh_123'],
      ['POST', 'https://external-api.example.test/v0/webhooks/wh_123/test'],
    ]);
    assert.deepEqual(calls[0].body.eventTypes, [
      'agreement.transitioned',
      'agreement.notification.triggered',
    ]);
    assert.deepEqual(calls[3].body, { filters: { ruleIds: ['payment-reminder'] } });
    assert.equal(calls[5].body, undefined);
  });
});

describe('ApiClient drafts requests', () => {
  function recordingClient(respond) {
    const calls = [];
    const client = new ApiClient({
      baseUrl: 'https://external-api.example.test',
      tokenProvider: () => 'access-token',
      fetch: async (url, init = {}) => {
        const call = {
          method: init.method,
          url: String(url).replace('https://external-api.example.test', ''),
          body: init.body ? JSON.parse(String(init.body)) : undefined,
          authorization: init.headers?.Authorization,
        };
        calls.push(call);
        return respond(call);
      },
    });
    return { client, calls };
  }

  it('returns the salts a preparation gives, so the signer\'s side can check a fingerprint before signing', async () => {
    const salt = `0x${'ab'.repeat(32)}`;
    const value = 'Wire sent on 1 December';
    const fingerprint = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'string' }], [salt, value]));
    const prepared = {
      revision: 2,
      typedData: { domain: {}, types: {}, primaryType: 'PermitInput', message: { payload: '0x' } },
      privateValues: [{ fieldName: 'comment', fingerprint, salt }],
      idSalt: `0x${'cd'.repeat(32)}`,
    };
    const { client } = recordingClient(() => jsonResponse(201, successEnvelope(prepared)));

    const result = await client.prepareInputDraft('i1', {
      revision: 2,
      signer: '0x1111111111111111111111111111111111111111',
      deadline: 1900000000,
    });

    assert.deepEqual(result, prepared);
    const [entry] = result.privateValues;
    assert.equal(
      keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'string' }], [entry.salt, value])),
      entry.fingerprint,
    );
  });

  it('reads an agreement\'s private values with their salts', async () => {
    const exported = {
      agreementId: 'a1',
      privateContents: true,
      idSalt: `0x${'cd'.repeat(32)}`,
      values: [
        {
          source: 'deployment',
          fieldName: 'effectiveDate',
          value: '2026-12-01',
          salt: `0x${'ab'.repeat(32)}`,
          fingerprint: `0x${'ef'.repeat(32)}`,
        },
      ],
    };
    const { client, calls } = recordingClient(() => jsonResponse(200, successEnvelope(exported)));

    const result = await client.getAgreementPrivateValues('a/1');

    assert.deepEqual(result, exported);
    assert.deepEqual(
      calls.map((call) => [call.method, call.url, call.authorization]),
      [['GET', '/v0/agreements/a%2F1/private-values', 'Bearer access-token']],
    );
  });

  it('calls each drafts route with its method, path and body, and unwraps the envelope', async () => {
    const { client, calls } = recordingClient((call) =>
      jsonResponse(
        call.method === 'POST' ? 201 : 200,
        call.method === 'GET' && /\/(templates|drafts|input-drafts|changes)(\?|$)/.test(call.url)
          ? { ...successEnvelope([{ id: 'x' }]), pageInfo: { limit: 1, nextCursor: null } }
          : successEnvelope({ echoed: call.url }),
      ),
    );
    const agreement = { metadata: { templateId: 'did:template:own' } };
    const prepare = { revision: 2, signer: '0x1111111111111111111111111111111111111111', deadline: 1900000000 };
    const signed = { revision: 2, signature: `0x${'1'.repeat(130)}` };

    const templates = await client.listTemplates();
    assert.deepEqual(templates.data, [{ id: 'x' }]);
    await client.getTemplate('did:template:own');
    await client.createTemplate({ agreement, notifications: { rules: [] } });
    await client.updateTemplate('did:template:own', { agreement });
    await client.deleteTemplate('did:template:own');
    await client.checkTemplate({ templateId: 'did:template:own' });

    const created = await client.createDraft({ templateId: 'did:template:own', chainId: 59141, values: { a: '1' } });
    assert.deepEqual(created, { echoed: '/v0/drafts' });
    await client.listDrafts();
    await client.getDraft('d1');
    await client.editDraft('d1', { revision: 1, values: { a: '2' } });
    await client.deleteDraft('d1');
    await client.listDraftChanges('d1');
    await client.checkDraft('d1');
    await client.getDraftLink('d1');
    await client.prepareDraft('d1', prepare);
    await client.deployDraft('d1', signed);

    await client.createInputDraft({ agreementId: 'a1', inputId: 'paymentProof', values: { txHash: '0x1' } });
    await client.listInputDrafts({ agreementId: 'a1' });
    await client.getInputDraft('i1');
    await client.editInputDraft('i1', { revision: 1, values: { txHash: '0x2' } });
    await client.deleteInputDraft('i1');
    await client.listInputDraftChanges('i1');
    await client.getInputDraftLink('i1');
    await client.prepareInputDraft('i1', prepare);
    await client.submitInputDraft('i1', signed);

    assert.deepEqual(
      calls.map((call) => [call.method, call.url, call.body]),
      [
        ['GET', '/v0/templates', undefined],
        ['GET', '/v0/templates/did%3Atemplate%3Aown', undefined],
        ['POST', '/v0/templates', { agreement, notifications: { rules: [] } }],
        ['PUT', '/v0/templates/did%3Atemplate%3Aown', { agreement }],
        ['DELETE', '/v0/templates/did%3Atemplate%3Aown', undefined],
        ['POST', '/v0/templates/check', { templateId: 'did:template:own' }],
        ['POST', '/v0/drafts', { templateId: 'did:template:own', chainId: 59141, values: { a: '1' } }],
        ['GET', '/v0/drafts', undefined],
        ['GET', '/v0/drafts/d1', undefined],
        ['PATCH', '/v0/drafts/d1', { revision: 1, values: { a: '2' } }],
        ['DELETE', '/v0/drafts/d1', undefined],
        ['GET', '/v0/drafts/d1/changes', undefined],
        ['POST', '/v0/drafts/d1/check', undefined],
        ['GET', '/v0/drafts/d1/link', undefined],
        ['POST', '/v0/drafts/d1/prepare', prepare],
        ['POST', '/v0/drafts/d1/deploy', signed],
        ['POST', '/v0/input-drafts', { agreementId: 'a1', inputId: 'paymentProof', values: { txHash: '0x1' } }],
        ['GET', '/v0/input-drafts?agreementId=a1', undefined],
        ['GET', '/v0/input-drafts/i1', undefined],
        ['PATCH', '/v0/input-drafts/i1', { revision: 1, values: { txHash: '0x2' } }],
        ['DELETE', '/v0/input-drafts/i1', undefined],
        ['GET', '/v0/input-drafts/i1/changes', undefined],
        ['GET', '/v0/input-drafts/i1/link', undefined],
        ['POST', '/v0/input-drafts/i1/prepare', prepare],
        ['POST', '/v0/input-drafts/i1/submit', signed],
      ],
    );
    assert.equal(calls.length, 25);
    assert.ok(calls.every((call) => call.authorization === 'Bearer access-token'));
  });

  it('surfaces a stale-revision refusal with its status and message', async () => {
    const { client } = recordingClient(() =>
      jsonResponse(409, {
        error: {
          code: 'conflict',
          message: 'The draft has changed since revision 1; it is at revision 2',
          requestId: 'req_test',
        },
      }),
    );

    await assert.rejects(client.editDraft('d1', { revision: 1, values: { a: '2' } }), (error) => {
      assert.equal(error.status, 409);
      assert.match(error.message, /changed since revision 1; it is at revision 2/);
      return true;
    });
  });
});
