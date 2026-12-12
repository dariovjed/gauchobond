import { hashPattern, refPattern, type Transition } from "./contracts.js";

type Properties = Record<string, object>;
const object = (properties: Properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const string = { type: "string" };
const height = { type: "integer", minimum: 0 };
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const list = (items: object) => ({ type: "array", items });
const choices = (...values: string[]) => ({ type: "string", enum: values });
const hash = { type: "string", pattern: hashPattern };
const ref = { type: "string", pattern: refPattern };
const address = { type: "string", minLength: 15, maxLength: 120, pattern: "^addr(_test)?1[0-9a-z]+$" };
const bytes = { type: "string", pattern: "^(?:[0-9a-f]{2})+$" };
const amount = { type: "string", pattern: "^[1-9][0-9]{0,19}$", description: "Positive base-unit integer, encoded in decimal. Maximum 18446744073709551615." };
const unsignedAmount = { type: "string", pattern: "^(0|[1-9][0-9]{0,19})$" };

export const depositParams = object({ id: ref });
export const transactionParams = object({ hash });
export const walletParams = object({ address });
const discoveryPage = { type: "string", pattern: "^[1-9][0-9]{0,2}$" };
export const discoveryQuery = object({ page: discoveryPage }, []);
export const fundingBody = object({ renter: address, provider: address, quantity: amount, reserveLovelace: amount }, ["renter", "provider", "quantity"]);
export const transitionBody = object({ payer: address, currentRef: ref });
const witness = { ...bytes, maxLength: 16_384 };
const sharing = object({ depositId: ref, token: hash });
export const authorizationBody = object({ ...sharing.properties, witnessSet: witness }, sharing.required);
export const submissionBody = { oneOf: [object({ bodyHash: hash, witnessSets: { ...list(witness), minItems: 1, maxItems: 8 } }), object({ bodyHash: hash, authorization: sharing })] };
export const transitions = {
  return: "Prepare provider confirmation of a vehicle return",
  refund: "Prepare a mutual refund after return",
  dispute: "Prepare a dispute opened by the payer participant",
  resolve: "Prepare mutual resolution of a disputed deposit",
} satisfies Record<Transition, string>;

const operation = choices("fund", "return", "refund", "dispute", "resolve");
const network = choices("local", "preprod");
const asset = object({ policyId: { type: "string", pattern: "^[0-9a-f]{56}$" }, assetName: { type: "string", pattern: "^(?:[0-9a-f]{2}){0,32}$" } });
const terms = object({ renter: address, provider: address, asset, quantity: amount, reserveLovelace: amount });
const preparationFields = {
  operation, network, depositId: ref, currentRef: nullable(ref), expectedOutputRef: ref, unsignedCbor: bytes, bodyHash: hash, terms,
  requiredSigners: list(object({ keyHash: { type: "string", pattern: "^[0-9a-f]{56}$" }, roles: list(string) })),
  payer: address, feeLovelace: unsignedAmount, payerInputs: list(ref),
  collateral: nullable(object({ inputs: list(ref), atRiskLovelace: unsignedAmount })),
  validity: object({ invalidBefore: nullable(height), invalidHereafter: height }),
  expiresAt: { type: "string", format: "date-time" },
};
const preparation = object(preparationFields);
const createdPreparation = object({ ...preparationFields, authorizationToken: hash }, Object.keys(preparationFields));
const deposit = object({
  id: ref, state: choices("pending", "funded", "returned", "disputed", "settled"),
  currentRef: nullable(ref), settlementRef: nullable(ref), terms: nullable(terms),
  history: list(object({ operation, transactionHash: hash, outputRef: ref, confirmedAt: { type: "string", format: "date-time" }, feeInputAddress: address }, ["operation", "transactionHash", "outputRef"])),
});
const error = object({ error: object({ code: string, message: string, requestId: string }) });
const json = (schema: object) => ({ "application/json": { schema } });
const response = (description: string, schema: object) => ({ description, content: json(schema) });
const descriptions: Record<number, string> = {
  400: "Malformed request or incorrect address, reference or participant", 404: "Unknown deposit or preparation", 409: "Invalid state, stale inputs or incomplete lineage",
  413: "Request body exceeds 64 KiB", 415: "Expected JSON", 422: "Build, evaluation, witness or ledger rejection", 429: "Preparation capacity reached", 503: "Blockchain provider unavailable",
};
const responses = (success: object, status = 200, failures: number[] = []) => ({
  [status]: response(status === 202 ? "Accepted for submission or already confirmed" : "Success", success),
  ...Object.fromEntries(failures.map((code) => [code, response(descriptions[code], error)])),
  default: response("Structured API error", error),
});
const idParam = { name: "id", in: "path", required: true, schema: ref, description: "Original funding hash and output index. URL-encode # as %23." };
const requestBody = (schema: object) => ({ required: true, content: json(schema) });

export const openapi = {
  openapi: "3.1.0",
  info: { title: "GauchoBond escrow API", version: "0.1.0" },
  paths: {
    "/health": { get: { operationId: "health", summary: "Check API process health", responses: responses(object({ status: choices("ok") })) } },
    "/ready": { get: { operationId: "readiness", summary: "Check the connected indexer and protocol parameters", responses: responses(object({ status: choices("ready"), network, asset, slot: height, blockHeight: height }), 200, [503]) } },
    "/v1/wallets/{address}/balance": { get: { operationId: "walletBalance", summary: "Read current UTxO holdings at a public test payment address", parameters: [{ name: "address", in: "path", required: true, schema: address }], responses: responses(object({ network, address, asset, quantity: unsignedAmount, lovelace: unsignedAmount, adaOnlyLovelace: unsignedAmount }), 200, [400, 503]) } },
    "/v1/wallets/{address}/deposits": { get: { operationId: "participantDeposits", summary: "Verify one page of registered funding references for a public participant address", parameters: [{ name: "address", in: "path", required: true, schema: address }, { name: "page", in: "query", schema: discoveryPage, description: "Starts at 1. A page can contain zero matches and a continuation page." }], responses: responses(object({ network, address, asset, deposits: list(deposit), nextPage: nullable(height) }), 200, [400, 409, 503]) } },
    "/v1/deposits/prepare": { post: { operationId: "prepareFund", summary: "Prepare a renter-funded deposit", requestBody: requestBody(fundingBody), responses: responses(createdPreparation, 200, [400, 413, 415, 422, 429, 503]) } },
    "/v1/deposits/{id}": { get: { operationId: "getDeposit", summary: "Read the verified lineage of an agreed funding reference", parameters: [idParam], responses: responses(deposit, 200, [400, 404, 409, 503]) } },
    ...Object.fromEntries(Object.entries(transitions).map(([action, summary]) => [`/v1/deposits/{id}/${action}/prepare`, {
      post: { operationId: `prepare_${action}`, summary, parameters: [idParam], requestBody: requestBody(transitionBody), responses: responses(createdPreparation, 200, [400, 404, 409, 413, 415, 422, 429, 503]) },
    }])),
    "/v1/transactions/submit": { post: { operationId: "submitTransaction", summary: "Verify and combine witnesses for a prepared body and submit it", requestBody: requestBody(submissionBody), responses: responses(object({ hash, status: choices("submitted", "confirmed"), duplicate: { type: "boolean" } }), 202, [400, 404, 409, 413, 415, 422, 503]) } },
    "/v1/transactions/{hash}": { get: { operationId: "getTransaction", summary: "Check the indexer for confirmation of a transaction", parameters: [{ name: "hash", in: "path", required: true, schema: hash }], responses: responses(object({ hash, status: choices("unconfirmed", "submitted", "confirmed", "invalid"), blockHeight: nullable(height), slot: nullable(height) }), 200, [400, 503]) } },
    "/v1/transactions/{hash}/preparation": { get: { operationId: "getPreparation", summary: "Retrieve the immutable unsigned preparation for independent signing", parameters: [{ name: "hash", in: "path", required: true, schema: hash }], responses: responses(preparation, 200, [400, 404, 409]) } },
    "/v1/transactions/{hash}/authorization": { post: { operationId: "authorizePreparation", summary: "Recover scoped signature progress or record one verified participant witness", parameters: [{ name: "hash", in: "path", required: true, schema: hash }], requestBody: requestBody(authorizationBody), responses: responses(object({ preparation, signedKeys: list(string), phase: choices("collecting", "expired", "submitted") }), 200, [400, 404, 409, 422, 503]) } },
  },
};
