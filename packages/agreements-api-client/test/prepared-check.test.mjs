import { test } from "node:test";
import assert from "node:assert/strict";
import { AgreementEngine, AgreementFactory, buildInputPayload, getDeploymentByChainId, inputToBytes32, } from "@shodai-network/agreements-protocol-evm";
import { PreparedPayloadMismatchError, assertPreparedDeploymentMatches, assertPreparedInputMatches, privateValueFingerprint, } from "../dist/index.js";
const SIGNER = "0x2222222222222222222222222222222222222222";
const PARTNER = "0x1111111111111111111111111111111111111111";
const CHAIN_ID = 59141;
const AGREEMENT = "0x3333333333333333333333333333333333333333";
const OTHER_CONTRACT = "0x9999999999999999999999999999999999999999";
const FACTORY = getDeploymentByChainId(CHAIN_ID).factory;
const ID_SALT = `0x${"ab".repeat(32)}`;
const SALT_A = `0x${"01".repeat(32)}`;
const SALT_B = `0x${"02".repeat(32)}`;
const DEADLINE = 1_900_000_000;
const DOC_URI = "https://api.example/v0/agreements/documents/doc-1";
function agreementJson(privacy) {
    return {
        metadata: { id: "did:example:check", templateId: "did:template:check", version: "1.0.0", name: "Check" },
        ...(privacy ? { privacy } : {}),
        content: { type: "md", data: "Check" },
        variables: {
            signerWallet: { type: "address", subtype: "participant", name: "Signer", validation: { required: true } },
            partnerWallet: { type: "address", subtype: "participant", name: "Partner", validation: { required: true } },
            effectiveDate: { type: "dateTime", name: "Effective date", validation: { required: true } },
            cap: { type: "uint256", name: "Cap", validation: { required: true } },
            report: { type: "string", name: "Report", validation: { required: true } },
            amount: { type: "uint256", name: "Amount", validation: { required: true } },
        },
        execution: {
            states: { ACTIVE: { name: "Active" }, REPORTED: { name: "Reported" } },
            initialize: {
                name: "Initialize",
                initialState: "ACTIVE",
                data: {
                    signerWallet: "${variables.signerWallet}",
                    partnerWallet: "${variables.partnerWallet}",
                    effectiveDate: "${variables.effectiveDate}",
                    cap: "${variables.cap}",
                },
            },
            inputs: {
                submitReport: {
                    type: "signedFields",
                    data: { report: "${variables.report}", amount: "${variables.amount}" },
                    issuer: "${variables.signerWallet.value}",
                },
            },
            transitions: [{ from: "ACTIVE", to: "REPORTED", conditions: [{ type: "isValid", input: "submitReport" }] }],
        },
    };
}
const PRIVATE = { contents: "fingerprint" };
const deployedPrivate = () => agreementJson({ ...PRIVATE, idSalt: ID_SALT });
// What the service returns for an input: the SDK's payload over the values
// with each text value replaced by its fingerprint.
function preparedInput(agreement, values, salts) {
    const onChain = { ...values };
    const privateValues = Object.entries(salts).map(([fieldName, salt]) => {
        const fingerprint = privateValueFingerprint(salt, String(values[fieldName]));
        onChain[fieldName] = fingerprint;
        return { fieldName, fingerprint, salt };
    });
    const idSalt = agreement.privacy?.idSalt;
    return {
        typedData: {
            domain: { name: "AgreementEngine", version: "1", chainId: CHAIN_ID, verifyingContract: AGREEMENT },
            types: {
                PermitInput: [
                    { name: "signer", type: "address" },
                    { name: "inputId", type: "bytes32" },
                    { name: "payload", type: "bytes" },
                    { name: "nonce", type: "uint256" },
                    { name: "deadline", type: "uint256" },
                ],
            },
            primaryType: "PermitInput",
            message: {
                signer: SIGNER,
                inputId: inputToBytes32("submitReport", idSalt),
                payload: buildInputPayload(agreement, "submitReport", onChain),
                nonce: "3",
                deadline: String(DEADLINE),
            },
        },
        privateValues,
    };
}
// What the service returns for a deployment: the payload the SDK signs for
// the salted JSON and the on-chain values, captured the way the service does.
async function preparedDeployment(draft, values, wallets, salts) {
    const isPrivate = !!draft.privacy;
    const agreement = isPrivate ? { ...draft, privacy: { ...PRIVATE, idSalt: ID_SALT } } : draft;
    const initValues = { ...values, ...wallets };
    const privateValues = Object.entries(salts).map(([fieldName, salt]) => {
        const fingerprint = privateValueFingerprint(salt, String(values[fieldName]));
        initValues[fieldName] = fingerprint;
        return { fieldName, fingerprint, salt };
    });
    let captured;
    const walletClient = {
        account: { address: SIGNER },
        signTypedData: async (request) => {
            captured = request;
            return "0x";
        },
    };
    const publicClient = { readContract: async () => 7n, getChainId: async () => CHAIN_ID };
    await new AgreementFactory({ factoryAddress: FACTORY }, { walletClient: walletClient, publicClient: publicClient }).createPermitSignature(walletClient, agreement, DEADLINE, { docUri: DOC_URI, initValues: initValues });
    const message = Object.fromEntries(Object.entries(captured.message).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value]));
    return {
        typedData: { domain: captured.domain, types: captured.types, primaryType: captured.primaryType, message },
        privateValues,
        ...(isPrivate ? { idSalt: ID_SALT } : {}),
        initValues,
    };
}
const mismatch = (pattern) => (error) => error instanceof PreparedPayloadMismatchError && pattern.test(error.message);
// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
const INPUT_VALUES = { report: "Q1 on track", amount: "5" };
const inputArgs = (agreement, prepared, values = INPUT_VALUES) => ({
    agreement,
    agreementAddress: AGREEMENT,
    chainId: CHAIN_ID,
    inputId: "submitReport",
    values,
    signer: SIGNER,
    deadline: DEADLINE,
    prepared,
});
test("a private input the service prepared from the reviewed values passes", () => {
    const agreement = deployedPrivate();
    assertPreparedInputMatches(inputArgs(agreement, preparedInput(agreement, INPUT_VALUES, { report: SALT_A })));
});
test("an input of an agreement that is not private passes with its values readable", () => {
    const agreement = agreementJson();
    assertPreparedInputMatches(inputArgs(agreement, preparedInput(agreement, INPUT_VALUES, {})));
});
test("an input whose fingerprint is of another text is refused", () => {
    const agreement = deployedPrivate();
    const prepared = preparedInput(agreement, { ...INPUT_VALUES, report: "Q1 behind" }, { report: SALT_A });
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/fingerprint of 'report' is not that of the value shown/));
});
test("an input whose fingerprint is right but whose payload carries another one is refused", () => {
    const agreement = deployedPrivate();
    const honest = preparedInput(agreement, INPUT_VALUES, { report: SALT_A });
    const other = preparedInput(agreement, { ...INPUT_VALUES, report: "Q1 behind" }, { report: SALT_B });
    const prepared = { ...honest, typedData: { ...honest.typedData, message: { ...honest.typedData.message, payload: other.typedData.message.payload } } };
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/values are not the values shown/));
});
test("an input whose number differs from the one reviewed is refused", () => {
    const agreement = deployedPrivate();
    const prepared = preparedInput(agreement, { ...INPUT_VALUES, amount: "500" }, { report: SALT_A });
    // The fingerprint entry is honest for the report; only the amount moved.
    prepared.privateValues[0].fingerprint = privateValueFingerprint(SALT_A, INPUT_VALUES.report);
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/values are not the values shown/));
});
test("a private text value left readable is refused", () => {
    const agreement = deployedPrivate();
    const prepared = preparedInput(agreement, INPUT_VALUES, {});
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/'report' would go on chain readable/));
});
test("an input prepared for another wallet, deadline or input is refused", () => {
    const agreement = deployedPrivate();
    const prepared = preparedInput(agreement, INPUT_VALUES, { report: SALT_A });
    const withMessage = (changes) => ({
        ...prepared,
        typedData: { ...prepared.typedData, message: { ...prepared.typedData.message, ...changes } },
    });
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, withMessage({ signer: PARTNER }))), mismatch(/another wallet/));
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, withMessage({ deadline: String(DEADLINE + 1) }))), mismatch(/deadline/));
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, withMessage({ inputId: inputToBytes32("other", ID_SALT) }))), mismatch(/another input/));
});
test("fingerprints returned for an agreement that is not private are refused", () => {
    const agreement = agreementJson();
    const prepared = preparedInput(agreement, INPUT_VALUES, {});
    prepared.privateValues.push({ fieldName: "report", fingerprint: privateValueFingerprint(SALT_A, "Q1 on track"), salt: SALT_A });
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/not private/));
});
test("an input the agreement does not have is refused as a mismatch", () => {
  const agreement = deployedPrivate();
  const prepared = preparedInput(agreement, INPUT_VALUES, { report: SALT_A });
  assert.throws(
    () => assertPreparedInputMatches({ ...inputArgs(agreement, prepared), inputId: "other" }),
    mismatch(/no such input to check against/),
  );
});

// ---------------------------------------------------------------------------
// Deployments
// ---------------------------------------------------------------------------
const DEPLOY_VALUES = { effectiveDate: "2027-02-01T00:00:00.000Z", cap: "1000" };
const PARTICIPANTS = [{ variableKey: "signerWallet", walletAddress: SIGNER }, { variableKey: "partnerWallet" }];
const WALLETS = { signerWallet: SIGNER, partnerWallet: PARTNER };
const deployArgs = (agreement, prepared, values = DEPLOY_VALUES) => ({
    agreement,
    chainId: CHAIN_ID,
    values,
    participants: PARTICIPANTS,
    signer: SIGNER,
    deadline: DEADLINE,
    prepared,
});
test("a private deployment the service prepared from the reviewed draft passes", async () => {
    const draft = agreementJson(PRIVATE);
    const prepared = await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A });
    await assertPreparedDeploymentMatches(deployArgs(draft, prepared));
});
test("a deployment of an agreement that is not private passes", async () => {
    const draft = agreementJson();
    const prepared = await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, {});
    await assertPreparedDeploymentMatches(deployArgs(draft, prepared));
});
test("a deployment whose private value was fingerprinted from another text is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const prepared = await preparedDeployment(draft, { ...DEPLOY_VALUES, effectiveDate: "2030-01-01T00:00:00.000Z" }, WALLETS, {
        effectiveDate: SALT_A,
    });
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(/fingerprint of 'effectiveDate' is not that of the value shown/));
});
test("a deployment with a number other than the one reviewed is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const prepared = await preparedDeployment(draft, { ...DEPLOY_VALUES, cap: "9999" }, WALLETS, { effectiveDate: SALT_A });
    prepared.privateValues[0].fingerprint = privateValueFingerprint(SALT_A, DEPLOY_VALUES.effectiveDate);
    prepared.initValues.effectiveDate = prepared.privateValues[0].fingerprint;
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(/'cap' is not the value shown/));
});
test("a deployment that puts another wallet in a slot the person filled is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const prepared = await preparedDeployment(draft, DEPLOY_VALUES, { ...WALLETS, signerWallet: PARTNER }, { effectiveDate: SALT_A });
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(/'signerWallet' is not the value shown/));
});
test("a deployment whose payload was built from other values than the ones returned is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const honest = await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A });
    const other = await preparedDeployment(draft, { ...DEPLOY_VALUES, cap: "9999" }, WALLETS, { effectiveDate: SALT_A });
    const prepared = { ...honest, typedData: other.typedData };
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(/values are not the values shown/));
});
test("a deployment built from another agreement than the draft is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const changed = agreementJson(PRIVATE);
    changed.execution.states.REPORTED.name = "Closed";
    const prepared = await preparedDeployment(changed, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A });
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(/not built from the agreement shown \(docHash\)/));
});
test("a private deployment that leaves its text value readable, or returns no name salt, is refused", async () => {
    const draft = agreementJson(PRIVATE);
    const readable = await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, {});
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, readable)), mismatch(/'effectiveDate' would go on chain readable/));
    const prepared = await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A });
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, { ...prepared, idSalt: undefined })), mismatch(/name salt was not returned/));
});

// ---------------------------------------------------------------------------
// The contract, the network and the signed fields
// ---------------------------------------------------------------------------
const withTypedData = (prepared, change) => ({ ...prepared, typedData: { ...prepared.typedData, ...change(prepared.typedData) } });
const withDomain = (prepared, changes) => withTypedData(prepared, ({ domain }) => ({ domain: { ...domain, ...changes } }));
// [what is wrong, the change to the payload, the refusal]
const WRONG_TARGETS = [
  ["another contract", (p) => withDomain(p, { verifyingContract: OTHER_CONTRACT }), /another contract/],
  ["another network", (p) => withDomain(p, { chainId: 1 }), /another network/],
  ["another protocol name", (p) => withDomain(p, { name: "Permit2" }), /not for the agreements protocol/],
  ["another protocol version", (p) => withDomain(p, { version: "2" }), /not for the agreements protocol/],
  ["an extra domain field", (p) => withDomain(p, { salt: SALT_A }), /not for the agreements protocol/],
  ["no types", (p) => withTypedData(p, () => ({ types: undefined })), /does not sign the fields/],
  [
    "a field left out of the types",
    (p) => withTypedData(p, ({ types, primaryType }) => ({ types: { [primaryType]: types[primaryType].slice(1) } })),
    /does not sign the fields/,
  ],
  [
    "a second struct",
    (p) => withTypedData(p, ({ types }) => ({ types: { ...types, Extra: [{ name: "a", type: "uint256" }] } })),
    /does not sign the fields/,
  ],
  [
    "a shortened domain type",
    (p) => withTypedData(p, ({ types }) => ({ types: { ...types, EIP712Domain: [{ name: "name", type: "string" }] } })),
    /does not sign the fields/,
  ],
];
for (const [what, change, refusal] of WRONG_TARGETS) {
  test(`an input prepared with ${what} is refused`, () => {
    const agreement = deployedPrivate();
    const prepared = change(preparedInput(agreement, INPUT_VALUES, { report: SALT_A }));
    assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(refusal));
  });
  test(`a deployment prepared with ${what} is refused`, async () => {
    const draft = agreementJson(PRIVATE);
    const prepared = change(await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A }));
    await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared)), mismatch(refusal));
  });
}
test("the full domain type may be listed among the types", () => {
  const agreement = deployedPrivate();
  const prepared = withTypedData(preparedInput(agreement, INPUT_VALUES, { report: SALT_A }), ({ types }) => ({
    types: {
      ...types,
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
    },
  }));
  assertPreparedInputMatches(inputArgs(agreement, prepared));
});
test("a payload the protocol SDK's engine asks a wallet to sign passes, so the fields checked are the ones it signs", async () => {
  const agreement = agreementJson();
  let request;
  const walletClient = {
    account: { address: SIGNER },
    signTypedData: async (typedData) => {
      request = typedData;
      return "0x";
    },
  };
  const publicClient = { readContract: async () => 3n, getChainId: async () => CHAIN_ID };
  const engine = new AgreementEngine(AGREEMENT, publicClient, walletClient);
  await engine.createPermitSignature(walletClient, agreement, "submitReport", INPUT_VALUES, DEADLINE);
  assertPreparedInputMatches(inputArgs(agreement, { typedData: request }));
});
test("a network with no known factory is refused unless the factory is given", async () => {
  const draft = agreementJson(PRIVATE);
  const prepared = withDomain(await preparedDeployment(draft, DEPLOY_VALUES, WALLETS, { effectiveDate: SALT_A }), { chainId: 31337 });
  const args = { ...deployArgs(draft, prepared), chainId: 31337 };
  await assert.rejects(assertPreparedDeploymentMatches(args), mismatch(/no agreement factory is known for network 31337/));
  await assertPreparedDeploymentMatches({ ...args, factoryAddress: FACTORY });
});

// ---------------------------------------------------------------------------
// Text is compared exactly
// ---------------------------------------------------------------------------
test("a deployment whose readable text differs only in letter case is refused", async () => {
  const draft = agreementJson();
  draft.variables.terms = { type: "string", name: "Terms", validation: { required: true } };
  draft.execution.initialize.data.terms = "${variables.terms}";
  const reviewed = { ...DEPLOY_VALUES, terms: "cap usd 100m" };
  await assertPreparedDeploymentMatches(deployArgs(draft, await preparedDeployment(draft, reviewed, WALLETS, {}), reviewed));
  const prepared = await preparedDeployment(draft, { ...reviewed, terms: "cap USD 100M" }, WALLETS, {});
  await assert.rejects(assertPreparedDeploymentMatches(deployArgs(draft, prepared, reviewed)), mismatch(/'terms' is not the value shown/));
});
test("a fingerprint in another letter case is refused", () => {
  const agreement = deployedPrivate();
  const prepared = preparedInput(agreement, INPUT_VALUES, { report: SALT_A });
  prepared.privateValues[0].fingerprint = `0x${prepared.privateValues[0].fingerprint.slice(2).toUpperCase()}`;
  assert.throws(() => assertPreparedInputMatches(inputArgs(agreement, prepared)), mismatch(/fingerprint of 'report'/));
});
test("a participant's wallet may differ in checksum case", async () => {
  const draft = agreementJson(PRIVATE);
  const mixed = "0xAbCdEf0123456789aBcDeF0123456789abcdef01";
  const prepared = await preparedDeployment(draft, DEPLOY_VALUES, { ...WALLETS, signerWallet: mixed.toLowerCase() }, { effectiveDate: SALT_A });
  await assertPreparedDeploymentMatches({
    ...deployArgs(draft, prepared),
    participants: [{ variableKey: "signerWallet", walletAddress: mixed }, { variableKey: "partnerWallet" }],
  });
});
