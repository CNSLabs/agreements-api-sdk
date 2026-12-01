type VariableLike = {
  type?: string;
  subType?: string;
};

/** A variable that holds a participant's wallet address. */
export function isParticipantAddressVariable(variable: VariableLike | undefined): boolean {
  return variable?.type === "address" && String(variable?.subType || "").toLowerCase() === "participant";
}

function isBlank(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

interface PickInitValueParams {
  key: string;
  /** What the draft's form holds, including the fields shown inside the document. */
  formValues: Record<string, unknown> | undefined;
  /** What is stored on the draft, after its participants were saved and their wallets resolved. */
  draftValues: Record<string, unknown> | undefined;
  participantKeys: string[];
}

/**
 * The value a draft is deployed with for one of its starting values.
 *
 * A participant's address comes from the Participants section: the backend
 * takes the address entered there or resolves one from the participant's
 * email, and stores it on the draft. The document shows the same variable as
 * a field, and whatever that field holds must not replace the participant's
 * wallet: a name or an email typed there used to stop the deployment with
 * "Invalid address".
 *
 * Every other starting value is what the form holds, and otherwise what the
 * draft has stored.
 */
export function pickInitValue({ key, formValues, draftValues, participantKeys }: PickInitValueParams): unknown {
  const formValue = formValues?.[key];
  const draftValue = draftValues?.[key];
  if (participantKeys.includes(key)) {
    return isBlank(draftValue) ? formValue : draftValue;
  }
  return isBlank(formValue) ? draftValue : formValue;
}
