import test from "node:test";
import assert from "node:assert/strict";

import { isParticipantAddressVariable, pickInitValue } from "./initValueSource.ts";

const WALLET = "0x30b996b2f3e48b45a8b27fd2ca2c37ebbe48cbe2";

test("a participant is deployed with the wallet resolved for them, whatever the document field holds", () => {
  assert.equal(
    pickInitValue({
      key: "investor",
      formValues: { investor: "investor@example.com" },
      draftValues: { investor: WALLET },
      participantKeys: ["investor"],
    }),
    WALLET,
  );
  assert.equal(
    pickInitValue({ key: "investor", formValues: {}, draftValues: { investor: WALLET }, participantKeys: ["investor"] }),
    WALLET,
  );
});

test("a participant without a resolved wallet falls back to the form, so a missing one is still reported", () => {
  assert.equal(
    pickInitValue({ key: "investor", formValues: { investor: WALLET }, draftValues: {}, participantKeys: ["investor"] }),
    WALLET,
  );
  assert.equal(
    pickInitValue({ key: "investor", formValues: { investor: "  " }, draftValues: { investor: "" }, participantKeys: ["investor"] }),
    "  ",
  );
  assert.equal(
    pickInitValue({ key: "investor", formValues: undefined, draftValues: undefined, participantKeys: ["investor"] }),
    undefined,
  );
});

test("any other starting value is what the form holds, then what the draft has stored", () => {
  assert.equal(
    pickInitValue({ key: "quarterCount", formValues: { quarterCount: "4" }, draftValues: { quarterCount: "2" }, participantKeys: ["investor"] }),
    "4",
  );
  assert.equal(
    pickInitValue({ key: "quarterCount", formValues: { quarterCount: "" }, draftValues: { quarterCount: "2" }, participantKeys: ["investor"] }),
    "2",
  );
  assert.equal(
    pickInitValue({ key: "quarterCount", formValues: {}, draftValues: {}, participantKeys: [] }),
    undefined,
  );
});

test("a participant address variable is an address marked as a participant, in either spelling of the marker", () => {
  assert.equal(isParticipantAddressVariable({ type: "address", subType: "participant" }), true);
  assert.equal(isParticipantAddressVariable({ type: "address", subType: "Participant" }), true);
  assert.equal(isParticipantAddressVariable({ type: "address" }), false);
  assert.equal(isParticipantAddressVariable({ type: "string", subType: "participant" }), false);
  assert.equal(isParticipantAddressVariable(undefined), false);
});
