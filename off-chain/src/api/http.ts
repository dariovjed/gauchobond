import Fastify, { LogController } from "fastify";
import { ApiError, type AuthorizationRequest, type FundingBody, type SubmissionBody, type Transition, type TransitionBody } from "./contracts.js";
import { authorizationBody, depositParams, discoveryQuery, fundingBody, openapi, submissionBody, transactionParams, transitionBody, transitions, walletParams } from "./openapi.js";
import type { EscrowService } from "./service.js";

type Service = Pick<EscrowService, "ready" | "lookup" | "fund" | "transition" | "submit" | "status" | "preparation" | "authorization" | "balance" | "discover" | "network" | "asset" | "close">;

export function createApi(service: Service, logging = false) {
  const api = Fastify({
    logger: logging,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 64 * 1024,
    requestTimeout: 20_000,
    handlerTimeout: 30_000,
    routerOptions: { maxParamLength: 120 },
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });
  api.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.method === "POST" && request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      throw new ApiError(415, "UNSUPPORTED_CONTENT_TYPE", "Send an application/json request body.");
    }
  });
  api.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-GauchoBond-Server-Time", String(Date.now()));
    return payload;
  });
  api.addHook("onResponse", async (request, reply) => {
    request.log.info({ route: request.routeOptions.url ?? "unmatched", method: request.method, statusCode: reply.statusCode }, "request complete");
  });
  api.addHook("onClose", async () => service.close());

  api.setNotFoundHandler((request, reply) => reply.code(404).send({
    error: { code: "NOT_FOUND", message: "No API route matches this request.", requestId: request.id },
  }));
  api.setErrorHandler((error, request, reply) => {
    const status = error && typeof error === "object" && "statusCode" in error ? error.statusCode : undefined;
    let failure: ApiError;
    if (error instanceof ApiError) failure = error;
    else if (status === 413) failure = new ApiError(413, "REQUEST_TOO_LARGE", "The JSON request body exceeds 64 KiB.");
    else if (status === 415) failure = new ApiError(415, "UNSUPPORTED_CONTENT_TYPE", "Send an application/json request body.");
    else if (status === 400) failure = new ApiError(400, "INVALID_REQUEST", "The request does not match the documented JSON or path schema.");
    else if (status === 503) failure = new ApiError(503, "REQUEST_TIMED_OUT", "The request timed out. Check transaction confirmation before retrying submission.");
    else failure = new ApiError(500, "INTERNAL_ERROR", "The API could not complete the request.");
    if (failure.status >= 500) request.log.warn({ code: failure.code }, "request failed");
    return reply.code(failure.status).send({ error: { code: failure.code, message: failure.message, requestId: request.id } });
  });

  api.get("/health", async () => ({ status: "ok" }));
  api.get("/ready", async () => ({ status: "ready", network: service.network, asset: service.asset, ...await service.ready() }));
  api.get("/openapi.json", async () => openapi);
  api.get<{ Params: { address: string } }>("/v1/wallets/:address/balance", { schema: { params: walletParams } }, (request) => service.balance(request.params.address));
  api.get<{ Params: { address: string }; Querystring: { page?: string } }>("/v1/wallets/:address/deposits", { schema: { params: walletParams, querystring: discoveryQuery } },
    (request) => service.discover(request.params.address, Number(request.query.page ?? "1")));
  api.post<{ Body: FundingBody }>("/v1/deposits/prepare", { schema: { body: fundingBody } }, (request) => service.fund(request.body));
  api.get<{ Params: { id: string } }>("/v1/deposits/:id", { schema: { params: depositParams } }, (request) => service.lookup(request.params.id));
  for (const operation of Object.keys(transitions) as Transition[]) {
    api.post<{ Params: { id: string }; Body: TransitionBody }>(`/v1/deposits/:id/${operation}/prepare`, {
      schema: { params: depositParams, body: transitionBody },
    }, (request) => service.transition(request.params.id, operation, request.body));
  }
  api.post<{ Body: SubmissionBody }>("/v1/transactions/submit", { schema: { body: submissionBody } }, async (request, reply) =>
    reply.code(202).send(await service.submit(request.body)));
  api.get<{ Params: { hash: string } }>("/v1/transactions/:hash", { schema: { params: transactionParams } }, (request) => service.status(request.params.hash));
  api.get<{ Params: { hash: string } }>("/v1/transactions/:hash/preparation", { schema: { params: transactionParams } }, (request) => service.preparation(request.params.hash));
  api.post<{ Params: { hash: string }; Body: AuthorizationRequest }>("/v1/transactions/:hash/authorization", { schema: { params: transactionParams, body: authorizationBody } },
    (request) => service.authorization(request.params.hash, request.body));
  return api;
}
