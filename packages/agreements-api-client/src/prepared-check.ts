import { encodeAbiParameters, isAddress, keccak256, type Hex } from "viem";
import {
  AgreementFactory,
  FieldType,
  buildInputPayload,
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
 *   those values, and compared with the payload to sign.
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
    if (!BYTES32.test(entry.salt) || !same(privateValueFingerprint(entry.salt, value), entry.fingerprint)) {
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
 * submitted, for the agreement as deployed (its JSON carries the name salt
 * when it is private).
 */
export function assertPreparedInputMatches(args: {
  agreement: AgreementJson;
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
  "docUri",
  "docHash",
  "initialState",
  "inputDefsHash",
  "transitionsHash",
  "initVarsHash",
  "verifiersHash",
  "actionsHash",
] as const;

/**
 * The deployment payload the SDK builds from this agreement JSON and these
 * on-chain values, with the nonce and chain of the payload being checked.
 * It runs the SDK's own signing path with a wallet that records what it is
 * asked to sign and signs nothing.
 */
async function rebuiltDeploymentMessage(
  agreement: AgreementJson,
  initValues: Record<string, unknown>,
  typedData: TypedData,
  signer: string,
  deadline: number,
): Promise<Record<string, unknown>> {
  let captured: { message: Record<string, unknown> } | undefined;
  const walletClient = {
    account: { address: signer },
    signTypedData: async (request: { message: Record<string, unknown> }) => {
      captured = request;
      return "0x";
    },
  };
  const publicClient = {
    readContract: async () => BigInt(String(typedData.message.nonce ?? 0)),
    getChainId: async () => Number(typedData.domain.chainId),
  };
  await new AgreementFactory(
    { factoryAddress: typedData.domain.verifyingContract as Hex },
    { walletClient: walletClient as never, publicClient: publicClient as never },
  ).createPermitSignature(walletClient as never, agreement, deadline, {
    docUri: String(typedData.message.docUri),
    initValues: initValues as never,
  });
  if (!captured) throw new PreparedPayloadMismatchError("the deployment could not be rebuilt");
  return captured.message;
}

/**
 * Checks a deployment prepared for signing against the draft the person
 * reviewed: its agreement JSON, the values saved with it, and its
 * participants. A participant named by email has the wallet the service set
 * up for that email, which cannot be checked here beyond its being an
 * address.
 */
export async function assertPreparedDeploymentMatches(args: {
  agreement: AgreementJson;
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
  for (const { name } of initVars) {
    if (!(name in initValues) && !(name in expected)) continue;
    if (!(name in expected)) {
      throw new PreparedPayloadMismatchError(`'${name}' has a value that was not shown`);
    }
    if (!same(initValues[name], expected[name])) {
      throw new PreparedPayloadMismatchError(`'${name}' is not the value shown`);
    }
  }

  // The agreement JSON as preparation made it: the draft's, with the name
  // salt in its privacy section for a private agreement.
  const agreement = privateContents
    ? ({ ...args.agreement, privacy: { contents: "fingerprint", idSalt } } as AgreementJson)
    : args.agreement;
  let rebuilt: Record<string, unknown>;
  try {
    rebuilt = await rebuiltDeploymentMessage(agreement, initValues, typedData, args.signer, args.deadline);
  } catch (error) {
    if (error instanceof PreparedPayloadMismatchError) throw error;
    throw new PreparedPayloadMismatchError(
      `the deployment cannot be rebuilt from the draft (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  for (const field of DEPLOYMENT_FIELDS) {
    if (!same(typedData.message[field], rebuilt[field])) {
      throw new PreparedPayloadMismatchError(
        field === "initVarsHash"
          ? "its values are not the values shown"
          : field === "docUri"
            ? "its document link differs"
            : `it is not built from the agreement shown (${field})`,
      );
    }
  }
}
