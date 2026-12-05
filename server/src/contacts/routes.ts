import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { Contact, Store } from "../store/types.js";

export interface ContactRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
}

interface AddBody {
  username: string;
  firstName?: string;
  lastName?: string;
  sharePhone?: boolean;
}
const addSchema = {
  body: {
    type: "object",
    required: ["username"],
    additionalProperties: false,
    properties: {
      username: { type: "string", minLength: 1, maxLength: 32 },
      firstName: { type: "string", maxLength: 64 },
      lastName: { type: "string", maxLength: 64 },
      sharePhone: { type: "boolean" },
    },
  },
};

/** Публичное представление контакта (приватная пометка владельца о пользователе). */
function contactView(c: Contact): object {
  return {
    username: c.contactUsername,
    firstName: c.firstName ?? null,
    lastName: c.lastName ?? null,
    sharePhone: c.sharePhone,
  };
}

/**
 * Контакты: приватный список «кого я добавил», с моим именем/фамилией для них и
 * флагом sharePhone (открыт ли мой телефон этому контакту).
 *   POST   /contacts            — добавить/обновить контакт.
 *   GET    /contacts            — мои контакты.
 *   DELETE /contacts/:username  — удалить контакт.
 */
export async function registerContactRoutes(app: FastifyInstance, deps: ContactRoutesDeps): Promise<void> {
  const { store, requireAuth } = deps;

  app.post<{ Body: AddBody }>(
    "/contacts",
    { preHandler: requireAuth, schema: addSchema },
    async (req, reply) => {
      const target = await store.getUserByUsername(req.body.username);
      if (!target) return reply.code(404).send({ error: "USER_NOT_FOUND" });
      if (target.id === req.userId) return reply.code(400).send({ error: "SELF_CONTACT" });
      const contact: Contact = {
        ownerId: req.userId!,
        contactUserId: target.id,
        contactUsername: target.username,
        firstName: req.body.firstName?.trim() || undefined,
        lastName: req.body.lastName?.trim() || undefined,
        sharePhone: req.body.sharePhone ?? false,
        createdAt: Date.now(),
      };
      await store.upsertContact(contact);
      return reply.code(201).send(contactView(contact));
    },
  );

  app.get("/contacts", { preHandler: requireAuth }, async (req, reply) => {
    const list = await store.listContacts(req.userId!);
    return reply.send({ contacts: list.map(contactView) });
  });

  app.delete<{ Params: { username: string } }>(
    "/contacts/:username",
    { preHandler: requireAuth },
    async (req, reply) => {
      const target = await store.getUserByUsername(req.params.username);
      if (!target) return reply.code(404).send({ error: "USER_NOT_FOUND" });
      await store.removeContact(req.userId!, target.id);
      return reply.code(204).send();
    },
  );
}
