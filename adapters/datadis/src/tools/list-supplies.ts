import { defineTool, z } from "@pontix/core/adapter";
import type { DatadisSession } from "../session.js";

export const listSuppliesInput = z.object({});

export const listSuppliesTool = defineTool<DatadisSession, typeof listSuppliesInput>({
  name: "list_supplies",
  description:
    "The electricity supply points on the account (one per meter), each with its cups (the supply's identifier, which the other tools take), " +
    "address, postal code, municipality, province, distributor, point type, and the dates the supply is valid (validTo is null while it is open-ended). " +
    "Start here when the account may have more than one supply. Data comes from Datadis and is the account holder's own.",
  descriptions: {
    es:
      "Los puntos de suministro eléctrico de la cuenta (uno por contador), cada uno con su cups (el identificador que piden las demás herramientas), " +
      "dirección, código postal, municipio, provincia, distribuidora, tipo de punto y fechas de vigencia (validTo es null si sigue abierto). " +
      "Empieza por aquí si la cuenta puede tener varios suministros. Los datos vienen de Datadis y son del titular de la cuenta.",
  },
  input: listSuppliesInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session) {
    const supplies = await session.supplies();
    return {
      supplies: supplies.map((supply) => ({
        cups: supply.cups,
        address: supply.address,
        postalCode: supply.postalCode,
        municipality: supply.municipality,
        province: supply.province,
        distributor: supply.distributor,
        distributorCode: supply.distributorCode,
        pointType: supply.pointType,
        validFrom: supply.validFrom,
        validTo: supply.validTo,
      })),
    };
  },
});
