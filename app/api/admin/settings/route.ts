import { withApiLogging } from "@/lib/api-logging";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ADMIN_EDITABLE_SETTING_KEYS } from "../../../../lib/admin-constants";
import { requireAdmin } from "../../../../lib/admin-auth";
import { updateAdminSetting } from "@/lib/admin-settings-service";
import { getSettingsByKeys } from "../../../../lib/db/queries";

const MAX_SETTING_JSON_BYTES = 16 * 1024;

const schema = z.object({
  key: z.string().min(1).max(128),
  valueJson: z.unknown().refine((value) => {
    try {
      const serialized = JSON.stringify(value);
      return serialized !== undefined && serialized.length <= MAX_SETTING_JSON_BYTES;
    } catch {
      return false;
    }
  }, "setting value 必须是可序列化且不超过 16KB 的 JSON"),
  note: z.string().max(500).optional(),
  updatedBy: z.string().max(100).optional()
});

export function GET(request: Request) {
  return withApiLogging(request, "api.admin.settings", () => handleGET(request));
}

async function handleGET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  const safeSettings = await getSettingsByKeys([...ADMIN_EDITABLE_SETTING_KEYS]);
  return NextResponse.json({ settings: safeSettings });
}

export function POST(request: Request) {
  return withApiLogging(request, "api.admin.settings", () => handlePOST(request));
}

async function handlePOST(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  try {
    return NextResponse.json(await updateAdminSetting(parsed.data));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "保存设置失败" }, { status: 400 });
  }
}
