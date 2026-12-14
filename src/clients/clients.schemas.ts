import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().nullable();
const mobile = text(20).refine(
  (v) => v.replace(/\D/g, '').length >= 10,
  'Enter a 10-digit mobile number',
);

const ClientFields = z.strictObject({
  name: text(120).min(1, 'Enter the client name'),
  contact_name: optText(120),
  phone: mobile,
  whatsapp: mobile.optional().nullable(),
  city: optText(80),
  address: optText(300),
  maps_url: z.string().trim().url().max(500).optional().nullable(),
});

export const CreateClient = ClientFields;

export const UpdateClient = ClientFields.partial().refine(
  (o) => Object.keys(o).length > 0,
  'Nothing to update',
);

export const ListClientsQuery = z.object({
  q: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export type CreateClientInput = z.infer<typeof CreateClient>;
export type UpdateClientInput = z.infer<typeof UpdateClient>;
export type ListClientsInput = z.infer<typeof ListClientsQuery>;
