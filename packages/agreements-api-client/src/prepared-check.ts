import { encodeAbiParameters, isAddress, keccak256, type Hex } from "viem";
import {
  AgreementFactory,
  FieldType,
  buildInputPayload,
  getDeploymentByChainId,
  getInputFieldMetadata,
  getRequiredInitVars,
  inputToBytes32,
  mapVariableTypeToFieldType,
  type AgreementJson,
} from "@shodai-network/agreements-protocol-evm";

/**
 * A check to run before a wallet is asked to sign what the service prepared
 * from a draft: the payload is rebuilt from what the person reviewed, and a
 * payload that differs is refused. A wallet shows a private agreement's
 * payload as hashes, so this check is what ties the signature to the
 * reviewed values:
 *
 * - each fingerprint is recomputed from the reviewed value and the salt the
 *   preparation returned;
 * - no private text value is left readable;
 * - the payload is rebuilt with the protocol SDK from the agreement JSON and
 *   those values, and compared with the payload to sign;
 * - the contract, the chain and the signed fields are compared with the ones
 *   the caller expects, never with what the payload itself says.
 *
 * Not checked, because the caller has nothing to compare them with: the nonce
 * (a wrong one is refused by the contract) and a deployment's document link,
 * which the service chooses when it prepares. The document itself is bound by
 * its hash.
 *
 * The check is only as good as what it is given. Pass the values, chain and
 * addresses the person was shown, not ones read from the preparation.
 *
 * It needs a protocol SDK that derives salted names for a private agreement
 * (the release after 0.2.0); with an older one a private payload is refused.
 *
 * Also exported on its own, as `@shodai-network/agreements-api-client/prepared-check`,
 * for a browser bundle that wants the check without the rest of the client.
 * It imports only viem and the protocol SDK.
 */

/** The salt behind one fingerprint in a prepared payload. */
type PrivateValueEntry = { fieldName: string; fingerprint: string; salt: string };

type TypedData = {
  domain: Record<string, unknown>;
  types: Record<string, ReadonlyArray<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
};

/** What the service prepared is not what the person reviewed. Nothing is signed. */
export class PreparedPayloadMismatchError extends Error {
  constructor(detail: string) {
    super(`What was prepared for signing does not match what you reviewed: ${detail}. Nothing was signed.`);
    this.name = "PreparedPayloadMismatchError";
  }
}

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

const DOMAIN_FIELDS = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

/** The fields AgreementEngine signs for an input, as the protocol SDK lists them. */
const PERMIT_INPUT_FIELDS = [
  { name: "signer", type: "address" },
  { name: "inputId", type: "bytes32" },
  { name: "payload", type: "bytes" },
  { name: "nonce", type: "uint256" },
  { name: "deadline", type: "uint256" },
];

/** A private value's fingerprint: keccak256(abi.encode(bytes32 salt, string value)). */
export function privateValueFingerprint(salt: string, value: string): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "bytes32" }, { type: "string" }], [salt as Hex, value]),
  ).toLowerCase() as Hex;
}

function privacyOf(agreement: unknown): { privateContents: boolean; idSalt?: string } {
  const privacy = (agreement as { privacy?: { contents?: unknown; idSalt?: unknown } } | null)?.privacy;
  const privateContents = !!privacy && typeof privacy === "object" && privacy.contents === "fingerprint";
  return {
    privateContents,
    idSalt: privateContents && typeof privacy!.idSalt === "string" ? privacy!.idSalt : undefined,
  };
}

function same(a: unknown, b: unknown): boolean {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function sameFields(
  a: ReadonlyArray<{ name: string; type: string }> | undefined,
  b: ReadonlyArray<{ name: string; type: string }>,
): boolean {
  return (
    Array.isArray(a) &&
    a.length === b.length &&
    b.every((field, index) => a[index]?.name === field.name && a[index]?.type === field.type)
  );
}

/**
 * The contract and chain a signature is good for, and the fields it covers.
 * A payload right in every value still signs something else if any of these
 * is not the one expected.
 */
function assertDomainAndTypes(
  typedData: TypedData,
  expected: {
    contractName: "AgreementEngine" | "AgreementFactory";
    chainId: number;
    verifyingContract: string;
    fields: ReadonlyArray<{ name: string; type: string }>;
  },
): void {
  const domain = typedData.domain ?? {};
  if (String(domain.chainId) !== String(expected.chainId)) {
    throw new PreparedPayloadMismatchError("it is for another network");
  }
  if (!same(domain.verifyingContract, expected.verifyingContract)) {
    throw new PreparedPayloadMismatchError("it is for another contract");
  }
  if (
    domain.name !== expected.contractName ||
    domain.version !== "1" ||
    Object.keys(domain).some((key) => !DOMAIN_FIELDS.some((field) => field.name === key))
  ) {
    throw new PreparedPayloadMismatchError("it is not for the agreements protocol");
  }
  const { EIP712Domain, ...types } = typedData.types ?? {};
  if (
    (EIP712Domain !== undefined && !sameFields(EIP712Domain, DOMAIN_FIELDS)) ||
    Object.keys(types).length !== 1 ||
    !sameFields(types[typedData.primaryType], expected.fields)
  ) {
    throw new PreparedPayloadMismatchError("it does not sign the fields the protocol defines");
  }
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/**
 * The reviewed values as they go on chain: each private text value replaced
 * by its fingerprint, once that fingerprint is recomputed from the value and
 * its salt. For an agreement that is not private, the values as they are.
 */
function withCheckedFingerprints(args: {
  privateContents: boolean;
  textFields: string[];
  reviewed: Record<string, unknown>;
  privateValues: PrivateValueEntry[];
}): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args.reviewed)) {
    if (isPresent(value)) values[key] = value;
  }
  if (!args.privateContents) {
    if (args.privateValues.length > 0) {
      throw new PreparedPayloadMismatchError("fingerprints were returned for an agreement that is not private");
    }
    return values;
  }

  const byField = new Map<string, PrivateValueEntry>();
  for (const entry of args.privateValues) {
    if (byField.has(entry.fieldName)) {
      throw new PreparedPayloadMismatchError(`'${entry.fieldName}' has more than one fingerprint`);
    }
    if (!args.textFields.includes(entry.fieldName)) {
      throw new PreparedPayloadMismatchError(`'${entry.fieldName}' has a fingerprint but is not a private text value`);
    }
    byField.set(entry.fieldName, entry);
  }
  for (const field of args.textFields) {
    const entry = byField.get(field);
    if (!(field in values)) {
      if (entry) throw new PreparedPayloadMismatchError(`'${field}' has a fingerprint but no value was reviewed`);
      continue;
    }
    const value = values[field];
    if (!entry) {
      throw new PreparedPayloadMismatchError(`'${field}' would go on chain readable`);
    }
    if (typeof value !== "string") {
      throw new PreparedPayloadMismatchError(`'${field}' is not text`);
    }
    // Compared exactly: the fingerprint goes on chain as text, so another
    // letter case would be another value.
    if (!BYTES32.test(entry.salt) || privateValueFingerprint(entry.salt, value) !== entry.fingerprint) {
      throw new PreparedPayloadMismatchError(`the fingerprint of '${field}' is not that of the value shown`);
    }
    values[field] = entry.fingerprint;
  }
  return values;
}

function assertSignerAndDeadline(message: Record<string, unknown>, signer: string, deadline: number): void {
  if (!same(message.signer, signer)) {
    throw new PreparedPayloadMismatchError("it names another wallet as the signer");
  }
  if (String(message.deadline) !== String(deadline)) {
    throw new PreparedPayloadMismatchError("its deadline is not the one asked for");
  }
}

/**
 * Checks an input prepared for signing against the values the person
 * submitted, for the agreement as deployed: its JSON (which carries the name
 * salt when it is private), its address and its chain.
 */
export function assertPreparedInputMatches(args: {
  agreement: AgreementJson;
  agreementAddress: string;
  chainId: number;
  inputId: string;
  values: Record<string, unknown>;
  signer: string;
  deadline: number;
  prepared: { typedData: TypedData; privateValues?: PrivateValueEntry[] };
}): void {
  const { typedData } = args.prepared;
  const privacy = privacyOf(args.agreement);
  if (privacy.privateContents && !privacy.idSalt) {
    throw new PreparedPayloadMismatchError("the private agreement has no name salt to check against");
  }
  if (typedData.primaryType !== "PermitInput") {
    throw new PreparedPayloadMismatchError("it is not an input");
  }
  assertDomainAndTypes(typedData, {
    contractName: "AgreementEngine",
    chainId: args.chainId,
    verifyingContract: args.agreementAddress,
    fields: PERMIT_INPUT_FIELDS,
  });
  assertSignerAndDeadline(typedData.message, args.signer, args.deadline);

  let fields: ReturnType<typeof getInputFieldMetadata>;
  try {
    fields = getInputFieldMetadata(args.agreement, args.inputId);
  } catch (error) {
    throw new PreparedPayloadMismatchError(
      `the agreement has no such input to check against (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const textFields = fields.filter((field) => field.fType === FieldType.STRING).map((field) => field.name);
  const values = withCheckedFingerprints({
    privateContents: privacy.privateContents,
    textFields,
    reviewed: args.values,
    privateValues: args.prepared.privateValues ?? [],
  });

  // The salt argument arrives with the protocol SDK release after 0.2.0. It
  // is typed here so the client also compiles against 0.2.0, which ignores
  // it: a private input's ID then differs, and the payload is refused.
  const saltedInputId = inputToBytes32 as (name: string, idSalt?: Hex) => Hex;
  if (!same(typedData.message.inputId, saltedInputId(args.inputId, privacy.idSalt as Hex | undefined))) {
    throw new PreparedPayloadMismatchError("it is for another input");
  }
  let payload: string;
  try {
    payload = buildInputPayload(args.agreement, args.inputId, values);
  } catch (error) {
    throw new PreparedPayloadMismatchError(
      `the input cannot be rebuilt from these values (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!same(typedData.message.payload, payload)) {
    throw new PreparedPayloadMismatchError("its values are not the values shown");
  }
}

const DEPLOYMENT_FIELDS = [
  "docHash",
  "initialState",
  "inputDefsHash",
  "transitionsHash",
  "initVarsHash",
  "verifiersHash",
  "actionsHash",
] as const;

type RebuiltDeployment = {
  types: Record<string, ReadonlyArray<{ name: string; type: string }>>;
  message: Record<string, unknown>;
};

/**
 * The deployment payload the SDK builds from this agreement JSON and these
 * on-chain values, for the factory and chain expected, with the nonce and
 * document link of the payload being checked. It runs the SDK's own signing path with a wallet that records what it is
 * asked to sign and signs nothing.
 */
async function rebuiltDeployment(
  agreement: AgreementJson,
  initValues: Record<string, unknown>,
  typedData: TypedData,
  expected: { signer: string; deadline: number; chainId: number; factoryAddress: string },
): Promise<RebuiltDeployment> {
  const { signer, deadline, chainId, factoryAddress } = expected;
  let captured: RebuiltDeployment | undefined;
  const walletClient = {
    account: { address: signer },
    signTypedData: async (request: RebuiltDeployment) => {
      captured = request;
      return "0x";
    },
  };
  const publicClient = {
    readContract: async () => BigInt(String(typedData.message.nonce ?? 0)),
    getChainId: async () => chainId,
  };
  await new AgreementFactory(
    { factoryAddress: factoryAddress as Hex },
    { walletClient: walletClient as never, publicClient: publicClient as never },
  ).createPermitSignature(walletClient as never, agreement, deadline, {
    docUri: String(typedData.message.docUri),
    initValues: initValues as never,
  });
  if (!captured) throw new PreparedPayloadMismatchError("the deployment could not be rebuilt");
  return captured;
}

/**
 * Checks a deployment prepared for signing against the draft the person
 * reviewed: its agreement JSON, the values saved with it, and its
 * participants and chain. A participant named by email has the wallet the
 * service set up for that email, which cannot be checked here beyond its
 * being an address.
 *
 * The factory is the one the protocol SDK lists for the chain. Pass
 * `factoryAddress` only for a chain the SDK does not list.
 */
export async function assertPreparedDeploymentMatches(args: {
  agreement: AgreementJson;
  chainId: number;
  factoryAddress?: string;
  values: Record<string, unknown>;
  participants: Array<{ variableKey: string; walletAddress?: string }>;
  signer: string;
  deadline: number;
  prepared: {
    typedData: TypedData;
    privateValues?: PrivateValueEntry[];
    idSalt?: string;
    initValues?: Record<string, unknown>;
  };
}): Promise<void> {
  const { typedData, initValues, idSalt } = args.prepared;
  if (typedData.primaryType !== "PermitAgreementWithActions") {
    throw new PreparedPayloadMismatchError("it is not a deployment");
  }
  const factoryAddress = args.factoryAddress ?? getDeploymentByChainId(args.chainId)?.factory;
  if (!factoryAddress) {
    throw new PreparedPayloadMismatchError(`no agreement factory is known for network ${args.chainId}`);
  }
  assertSignerAndDeadline(typedData.message, args.signer, args.deadline);
  if (!initValues || typeof initValues !== "object") {
    throw new PreparedPayloadMismatchError("the values going on chain were not returned");
  }

  const { privateContents } = privacyOf(args.agreement);
  if (privateContents && !(typeof idSalt === "string" && BYTES32.test(idSalt))) {
    throw new PreparedPayloadMismatchError("the private agreement's name salt was not returned");
  }
  if (!privateContents && idSalt !== undefined) {
    throw new PreparedPayloadMismatchError("a name salt was returned for an agreement that is not private");
  }

  const initVars = getRequiredInitVars(
    (args.agreement.execution?.initialize?.data || {}) as never,
    (args.agreement.variables || {}) as never,
  );
  const textFields = initVars
    .filter((variable) => mapVariableTypeToFieldType(variable.type) === FieldType.STRING)
    .map((variable) => variable.name);
  const expected = withCheckedFingerprints({
    privateContents,
    textFields,
    reviewed: args.values,
    privateValues: args.prepared.privateValues ?? [],
  });
  for (const participant of args.participants) {
    const onChain = initValues[participant.variableKey];
    if (participant.walletAddress) {
      expected[participant.variableKey] = participant.walletAddress;
    } else if (typeof onChain === "string" && isAddress(onChain)) {
      // Named by email: the wallet set up for that email.
      expected[participant.variableKey] = onChain;
    }
  }

  // Every value the agreement is created with is one the person was shown.
  // Text is compared exactly; only an address or other hex may differ in case.
  const onChainValues: Record<string, unknown> = {};
  for (const { name } of initVars) {
    if (!(name in initValues) && !(name in expected)) continue;
    if (!(name in expected)) {
      throw new PreparedPayloadMismatchError(`'${name}' has a value that was not shown`);
    }
    const matches = textFields.includes(name)
      ? String(initValues[name]) === String(expected[name])
      : same(initValues[name], expected[name]);
    if (!matches) {
      throw new PreparedPayloadMismatchError(`'${name}' is not the value shown`);
    }
    // The same value as the one shown, in the form the service encoded it:
    // an address typed without its checksum case is one the SDK refuses.
    onChainValues[name] = initValues[name];
  }

  // The agreement JSON as preparation made it: the draft's, with the name
  // salt in its privacy section for a private agreement.
  const agreement = privateContents
    ? ({ ...args.agreement, privacy: { contents: "fingerprint", idSalt } } as AgreementJson)
    : args.agreement;
  let rebuilt: RebuiltDeployment;
  try {
    rebuilt = await rebuiltDeployment(agreement, onChainValues, typedData, {
      signer: args.signer,
      deadline: args.deadline,
      chainId: args.chainId,
      factoryAddress,
    });
  } catch (error) {
    if (error instanceof PreparedPayloadMismatchError) throw error;
    throw new PreparedPayloadMismatchError(
      `the deployment cannot be rebuilt from the draft (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  assertDomainAndTypes(typedData, {
    contractName: "AgreementFactory",
    chainId: args.chainId,
    verifyingContract: factoryAddress,
    fields: rebuilt.types.PermitAgreementWithActions,
  });
  for (const field of DEPLOYMENT_FIELDS) {
    if (!same(typedData.message[field], rebuilt.message[field])) {
      throw new PreparedPayloadMismatchError(
        field === "initVarsHash"
          ? "its values are not the values shown"
          : `it is not built from the agreement shown (${field})`,
      );
    }
  }
}
