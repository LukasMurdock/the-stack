import { turretComplianceSchema } from "../../contracts/turret-policy";
import type { TurretCompliance } from "../../contracts/turret-policy";

type JsonValue =
	| string
	| number
	| boolean
	| null
	| ReadonlyArray<JsonValue>
	| { readonly [key: string]: JsonValue | undefined };

type KVNamespaceRead = Pick<KVNamespace, "get">;
type KVNamespaceWrite = Pick<KVNamespace, "get" | "put">;

const COMPLIANCE_KEY = "cfg:compliance:active";

function normalizeTurretCompliance(
	input: JsonValue | undefined
): TurretCompliance {
	const parsed = turretComplianceSchema.safeParse(input);
	if (parsed.success) {
		return parsed.data;
	}
	return turretComplianceSchema.parse({});
}

async function readTurretCompliance(env: {
	TURRET_CFG: KVNamespaceRead;
}): Promise<TurretCompliance> {
	const raw = await env.TURRET_CFG.get<JsonValue>(COMPLIANCE_KEY, "json");
	return normalizeTurretCompliance(raw);
}

async function writeTurretCompliance(
	env: { TURRET_CFG: KVNamespaceWrite },
	next: TurretCompliance
): Promise<void> {
	await env.TURRET_CFG.put(COMPLIANCE_KEY, JSON.stringify(next));
}

export {
	COMPLIANCE_KEY,
	normalizeTurretCompliance,
	readTurretCompliance,
	writeTurretCompliance,
};
