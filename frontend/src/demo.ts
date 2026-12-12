import { request, requestPreparation, type DemoAdapter, type Identity, type Role } from "./api";

export function createDemo(base = ""): DemoAdapter {
  return {
    participants: () => request<Record<Role, Identity>>(base, "/local-demo/participants"),
    fund: (quantity) => requestPreparation(base, "/local-demo/fund", { quantity }),
    prepare: (role, id, action, currentRef) => requestPreparation(base, "/local-demo/prepare", { role, id, action, currentRef }),
    sign: async (role, bodyHash, authorization) => (await request<{ witnessSet: string }>(base, "/local-demo/sign", { role, bodyHash, authorization })).witnessSet,
  };
}
