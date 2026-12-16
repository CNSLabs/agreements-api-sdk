// Writes prepared-payloads.json beside this file: a private agreement, a
// draft and an input draft of it, and the payloads the service would prepare
// from them, built with the protocol SDK the API client resolves. The MCP
// server's tests serve these from a stub API and expect the preparation tools
// to hand the payloads back, and to refuse them once a draft value is changed.
//
// Run from this package after building the API client:
//   node test/fixtures/generate-prepared-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const clientDir = new URL('../../../agreements-api-client/', import.meta.url);
const sdk = createRequire(new URL('package.json', clientDir))('@shodai-network/agreements-protocol-evm');
const { privateValueFingerprint } = await import(new URL('dist/index.js', clientDir).href);

const SIGNER = '0x2222222222222222222222222222222222222222';
const PARTNER = '0x1111111111111111111111111111111111111111';
const AGREEMENT = '0x3333333333333333333333333333333333333333';
const FACTORY = sdk.getDeploymentByChainId(59141).factory;
const ID_SALT = `0x${'ab'.repeat(32)}`;
const SALT_A = `0x${'01'.repeat(32)}`;
const SALT_B = `0x${'02'.repeat(32)}`;
const DEADLINE = 1_900_000_000;
const PRIVATE = { contents: 'fingerprint' };

const draftAgreement = {
  metadata: { id: 'did:example:check', templateId: 'did:template:check', version: '1.0.0', name: 'Check' },
  privacy: PRIVATE,
  content: { type: 'md', data: 'Check' },
  variables: {
    signerWallet: { type: 'address', subtype: 'participant', name: 'Signer', validation: { required: true } },
    partnerWallet: { type: 'address', subtype: 'participant', name: 'Partner', validation: { required: true } },
    effectiveDate: { type: 'dateTime', name: 'Effective date', validation: { required: true } },
    cap: { type: 'uint256', name: 'Cap', validation: { required: true } },
    report: { type: 'string', name: 'Report', validation: { required: true } },
    amount: { type: 'uint256', name: 'Amount', validation: { required: true } },
  },
  execution: {
    states: { ACTIVE: { name: 'Active' }, REPORTED: { name: 'Reported' } },
    initialize: {
      name: 'Initialize',
      initialState: 'ACTIVE',
      data: {
        signerWallet: '${variables.signerWallet}',
        partnerWallet: '${variables.partnerWallet}',
        effectiveDate: '${variables.effectiveDate}',
        cap: '${variables.cap}',
      },
    },
    inputs: {
      submitReport: {
        type: 'signedFields',
        data: { report: '${variables.report}', amount: '${variables.amount}' },
        issuer: '${variables.signerWallet.value}',
      },
    },
    transitions: [{ from: 'ACTIVE', to: 'REPORTED', conditions: [{ type: 'isValid', input: 'submitReport' }] }],
  },
};
const deployedAgreement = { ...draftAgreement, privacy: { ...PRIVATE, idSalt: ID_SALT } };

// The deployment, prepared as the service does: the SDK's signing path run
// with a wallet that records what it is asked to sign.
const draftValues = { effectiveDate: '2027-02-01T00:00:00.000Z', cap: '1000' };
const dateFingerprint = privateValueFingerprint(SALT_A, draftValues.effectiveDate);
const initValues = { ...draftValues, effectiveDate: dateFingerprint, signerWallet: SIGNER, partnerWallet: PARTNER };
let captured;
const walletClient = {
  account: { address: SIGNER },
  signTypedData: async (request) => {
    captured = request;
    return '0x';
  },
};
const publicClient = { readContract: async () => 7n, getChainId: async () => 59141 };
await new sdk.AgreementFactory({ factoryAddress: FACTORY }, { walletClient, publicClient }).createPermitSignature(
  walletClient,
  deployedAgreement,
  DEADLINE,
  { docUri: 'https://api.example/v0/agreements/documents/doc-1', initValues },
);
const plain = (message) =>
  Object.fromEntries(Object.entries(message).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value]));

// The input, prepared the same way: the SDK's payload over the values with
// the text value replaced by its fingerprint.
const inputValues = { report: 'Q1 on track', amount: '5' };
const reportFingerprint = privateValueFingerprint(SALT_B, inputValues.report);

const fixtures = {
  signer: SIGNER,
  deadline: DEADLINE,
  draft: {
    id: 'd1',
    displayName: 'Check',
    chainId: 59141,
    agreement: draftAgreement,
    values: draftValues,
    participants: [{ variableKey: 'signerWallet', walletAddress: SIGNER }, { variableKey: 'partnerWallet', email: 'partner@example.com' }],
    observers: [],
    revision: 2,
    status: 'draft',
  },
  preparedDeployment: {
    revision: 2,
    typedData: { domain: captured.domain, types: captured.types, primaryType: captured.primaryType, message: plain(captured.message) },
    privateValues: [{ fieldName: 'effectiveDate', fingerprint: dateFingerprint, salt: SALT_A }],
    idSalt: ID_SALT,
    initValues,
  },
  agreement: { id: 'a1', address: AGREEMENT, chainId: 59141, status: 'Deployed', displayName: 'Check', json: deployedAgreement },
  inputDraft: {
    id: 'i1',
    agreementId: 'a1',
    inputId: 'submitReport',
    values: inputValues,
    revision: 2,
    status: 'draft',
    applies: true,
    acceptingStates: ['ACTIVE'],
    finalStates: ['REPORTED'],
  },
  preparedInput: {
    revision: 2,
    typedData: {
      domain: { name: 'AgreementEngine', version: '1', chainId: 59141, verifyingContract: AGREEMENT },
      types: {
        PermitInput: [
          { name: 'signer', type: 'address' },
          { name: 'inputId', type: 'bytes32' },
          { name: 'payload', type: 'bytes' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'PermitInput',
      message: {
        signer: SIGNER,
        inputId: sdk.inputToBytes32('submitReport', ID_SALT),
        payload: sdk.buildInputPayload(deployedAgreement, 'submitReport', { ...inputValues, report: reportFingerprint }),
        nonce: '3',
        deadline: String(DEADLINE),
      },
    },
    privateValues: [{ fieldName: 'report', fingerprint: reportFingerprint, salt: SALT_B }],
    idSalt: ID_SALT,
  },
};
writeFileSync(new URL('prepared-payloads.json', import.meta.url), `${JSON.stringify(fixtures, null, 2)}\n`);
console.log('wrote prepared-payloads.json');
